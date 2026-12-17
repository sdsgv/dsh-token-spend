/**
 * Host half of the live token-spend meter.
 *
 * Every model call in this process passes through the `llm/stream` waterfall,
 * and adapters emit a `usage` chunk before the terminal `finish`. This plugin
 * wraps that iterable, adds each reported usage sample into a process-wide
 * ledger (Beijing peak / off-peak buckets, because DeepSeek prices those two
 * windows differently), and answers the browser half over two same-origin
 * routes. Nothing model-visible is added.
 *
 * On first start it backfills the machine's PREVIOUS spend from DSH's own
 * session-projection cache — the authoritative per-session `tokenUsage`
 * projection (provider-reported input / cacheRead / cacheWrite / output),
 * summed across every stored session. The backfill is frozen once; from then
 * on only genuinely-new calls accrue live, so the running total stays
 * "everything before + everything after" with no double-count.
 *
 * The ledger survives restarts in `<DSH_HOME>/token-spend/ledger.json`.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** The webserver carries the browser half's two reads and one write. */
export const inject = ['webServer']

/** Same-origin prefix; the client half fetches these exact paths. */
const ROUTE_BASE = '/dsh-token-spend'

/** Ledger file format version; a mismatch starts a fresh ledger. */
const LEDGER_VERSION = 7

/** Coalescing window for disk writes: a streaming turn must not hit the disk per chunk. */
const SAVE_DELAY_MS = 1500

/** Process-wide handoff so a hot-swapped copy adopts the same counters instead of forking them. */
const LIVE_KEY = Symbol.for('dsh-token-spend.live')

/** One usage bucket: the four disjoint counters plus the call count. */
function emptyBucket() {
  return { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 }
}

/** A ledger with nothing counted yet. */
function emptyLedger() {
  return {
    version: LEDGER_VERSION,
    since: null,
    updatedAt: null,
    buckets: { peak: emptyBucket(), offpeak: emptyBucket() },
    models: Object.create(null),
    sessions: Object.create(null),
    calls: [],
    days: Object.create(null),
    history: null,
  }
}

/** A zero-value history baseline, shaped like a usage bucket plus provenance. */
function emptyHistory() {
  return {
    uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0,
    sessions: 0, source: '', importedAt: null,
  }
}

/** The DSH home directory: the profile's own anchor, never a guessed install path. */
function homeDir() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  return path.join(os.homedir(), '.dsh')
}

/** Where our running total lives. */
function ledgerPath() {
  return path.join(homeDir(), 'token-spend', 'ledger.json')
}

/** Where DSH checkpoints the per-session tokenUsage projection. */
function projectionCacheDir() {
  return path.join(homeDir(), 'storages', 'session_projcache', 'sessions')
}

/** Coerce one stored counter to a non-negative finite integer. */
function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function validMapKey(key) {
  return typeof key === 'string' && key !== '' && key !== '__proto__' && key !== 'prototype' && key !== 'constructor'
}

/** Accept a stored bucket only when it looks like one; anything else counts as empty. */
function readBucket(raw, includeBands = true) {
  const bucket = emptyBucket()
  if (raw === null || typeof raw !== 'object') return bucket
  bucket.uncachedInput = count(raw.uncachedInput)
  bucket.cacheRead = count(raw.cacheRead)
  bucket.cacheWrite = count(raw.cacheWrite)
  bucket.output = count(raw.output)
  bucket.calls = count(raw.calls)
  // Keep the time-band split used by model and period pricing across restarts.
  if (includeBands && raw.peak && typeof raw.peak === 'object') bucket.peak = readBucket(raw.peak, false)
  if (includeBands && raw.offpeak && typeof raw.offpeak === 'object') bucket.offpeak = readBucket(raw.offpeak, false)
  return bucket
}

/** Fill unclassified legacy volume at the conservative peak rate; keep known bands. */
function completeBands(bucket, fallback = 'peak') {
  bucket.peak ??= emptyBucket()
  bucket.offpeak ??= emptyBucket()
  for (const key of Object.keys(emptyBucket())) {
    const remainder = Math.max(0, bucket[key] - bucket.peak[key] - bucket.offpeak[key])
    bucket[fallback][key] += remainder
  }
  return bucket
}

/** Accept a stored history block only when it looks like one. */
function readHistory(raw) {
  const history = emptyHistory()
  if (raw === null || typeof raw !== 'object') return history
  history.uncachedInput = count(raw.uncachedInput)
  history.cacheRead = count(raw.cacheRead)
  history.cacheWrite = count(raw.cacheWrite)
  history.output = count(raw.output)
  history.sessions = count(raw.sessions)
  history.source = typeof raw.source === 'string' ? raw.source : ''
  history.importedAt = typeof raw.importedAt === 'number' ? raw.importedAt : null
  return history
}

/** A history block counts as "imported" only when it carries real token volume. */
function hasHistory(history) {
  return history !== null && (history.uncachedInput + history.cacheRead + history.cacheWrite + history.output) > 0
}

/** Accept a stored per-model map only when it looks like one. */
function readModels(raw) {
  const models = Object.create(null)
  if (raw === null || typeof raw !== 'object') return models
  for (const key of Object.keys(raw)) {
    if (!validMapKey(key)) continue
    const bucket = completeBands(readBucket(raw[key]))
    if (bucket.uncachedInput + bucket.cacheRead + bucket.cacheWrite + bucket.output === 0) continue
    models[key] = bucket
  }
  return models
}

function readSessions(raw) {
  const sessions = Object.create(null)
  if (raw === null || typeof raw !== 'object') return sessions
  for (const [key, value] of Object.entries(raw)) {
    if (!validMapKey(key) || value === null || typeof value !== 'object') continue
    sessions[key] = {
      bucket: readBucket(value.bucket),
      models: readModels(value.models),
      updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : null,
    }
  }
  return sessions
}

function readCalls(raw, limit = 10000) {
  if (!Array.isArray(raw)) return []
  return raw.slice(-limit).filter(item => item && typeof item === 'object'
    && Number.isFinite(item.at))
    .map(item => {
      const peak = item.peak === true
      const bucket = readBucket(item.bucket)
      if (!bucket.peak && !bucket.offpeak) {
        bucket.peak = emptyBucket()
        bucket.offpeak = emptyBucket()
        const band = bucket[peak ? 'peak' : 'offpeak']
        band.uncachedInput = bucket.uncachedInput
        band.cacheRead = bucket.cacheRead
        band.cacheWrite = bucket.cacheWrite
        band.output = bucket.output
        band.calls = bucket.calls
      }
      return {
        at: item.at,
        sessionId: typeof item.sessionId === 'string' ? item.sessionId : 'unknown',
        model: validMapKey(item.model) ? item.model : 'unknown',
        bucket,
        peak,
      }
    })
}

function readDays(raw) {
  const days = Object.create(null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return days
  for (const [date, value] of Object.entries(raw)) {
    if (!validMapKey(date) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !value || typeof value !== 'object') continue
    const models = readModels(value.models)
    if (Object.keys(models).length) days[date] = { models }
  }
  return days
}

/** Read the ledger, tolerating a missing, unreadable, or older file. */
function loadLedger() {
  const file = ledgerPath()
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyLedger()
    throw new Error(`cannot read token ledger: ${error?.message ?? error}`)
  }
  if (raw === null || typeof raw !== 'object' || ![5, 6, LEDGER_VERSION].includes(raw.version)) {
    throw new Error(`unsupported token ledger version: ${raw?.version ?? 'invalid'}`)
  }
  const buckets = raw.buckets !== null && typeof raw.buckets === 'object' ? raw.buckets : {}
  const calls = readCalls(raw.calls)
  const days = readDays(raw.days)
  if (raw.version !== LEDGER_VERSION && Object.keys(days).length === 0) {
    // Migration must see the complete legacy call history, not only the retained detail tail.
    for (const call of readCalls(raw.calls, Number.MAX_SAFE_INTEGER)) {
      const date = dateKey(call.at)
      const models = days[date]?.models ?? (days[date] = { models: Object.create(null) }).models
      models[call.model] = addBuckets(models[call.model] ?? emptyBucket(), call.bucket)
    }
  }
  return {
    version: LEDGER_VERSION,
    since: typeof raw.since === 'number' ? raw.since : null,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
    buckets: { peak: readBucket(buckets.peak), offpeak: readBucket(buckets.offpeak) },
    models: readModels(raw.models),
    sessions: readSessions(raw.sessions),
    calls,
    days,
    history: readHistory(raw.history),
  }
}

/** Replace the ledger's counters in place so a live reader keeps one object. */
function adoptLedger(target, source) {
  target.version = LEDGER_VERSION
  target.since = source.since
  target.updatedAt = source.updatedAt
  target.buckets.peak = source.buckets.peak
  target.buckets.offpeak = source.buckets.offpeak
  target.models = source.models
  target.sessions = source.sessions
  target.calls = source.calls
  target.days = source.days
  target.history = source.history
  return target
}

/** Write the ledger now; failures are reported once and never break a model call. */
function writeLedger(ledger, report) {
  const file = ledgerPath()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
    fs.renameSync(tmp, file)
    return true
  } catch (error) {
    report(`cannot save the token ledger: ${error?.message ?? error}`)
    return false
  }
}

/**
 * Backfill previous spend from DSH's session-projection cache.
 *
 * Each stored session checkpoints a `tokenUsage` projection — the authoritative
 * per-session fold of provider-reported usage, in the same four disjoint
 * buckets this ledger uses (uncachedInput / cacheRead / cacheWrite / output).
 * Summing every checkpoint reproduces the machine's complete historical spend,
 * including sessions that predate this plugin and sessions whose tokens no
 * third-party ledger ever recorded.
 * @param {function(string): void} report - warning sink.
 * @returns the summed history, or null when nothing usable was found.
 */
function importProjectionHistory(report) {
  const dir = projectionCacheDir()
  let files
  try {
    files = fs.readdirSync(dir)
  } catch {
    return null
  }

  const history = emptyHistory()
  let sessions = 0
  let seen = 0

  for (const name of files) {
    if (!name.endsWith('.json')) continue
    seen++
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    } catch {
      continue
    }
    const totals = raw?.record?.rows?.tokenUsage?.val?.totals
    if (totals === null || typeof totals !== 'object') continue
    const uncachedInput = count(totals.uncachedInputTokens)
    const cacheRead = count(totals.cacheReadTokens)
    const cacheWrite = count(totals.cacheWriteTokens)
    const output = count(totals.outputTokens)
    if (uncachedInput + cacheRead + cacheWrite + output === 0) continue
    sessions++
    history.uncachedInput += uncachedInput
    history.cacheRead += cacheRead
    history.cacheWrite += cacheWrite
    history.output += output
  }

  if (sessions === 0) return null
  history.sessions = sessions
  history.source = `session-projection cache (${seen} files)`
  history.importedAt = Date.now()
  return history
}

/**
 * Whether one instant falls in DeepSeek's peak window: Beijing time,
 * Monday through Friday, 09:00-12:00 and 14:00-18:00. Public holidays are not
 * modelled — they bill at off-peak and are counted as peak here, which
 * overstates the bill rather than understating it.
 */
function isPeakHour(date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      weekday: 'short',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(date)
    const weekday = parts.find(part => part.type === 'weekday')?.value ?? ''
    const hour = Number(parts.find(part => part.type === 'hour')?.value ?? '')
    if (!['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday)) return false
    if (!Number.isFinite(hour)) return false
    return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
  } catch {
    const day = date.getDay()
    if (day === 0 || day === 6) return false
    const hour = date.getHours()
    return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
  }
}

/** Sum two buckets into one. */
function addBuckets(left, right) {
  const total = {
    uncachedInput: (left.uncachedInput || 0) + (right.uncachedInput || 0),
    cacheRead: (left.cacheRead || 0) + (right.cacheRead || 0),
    cacheWrite: (left.cacheWrite || 0) + (right.cacheWrite || 0),
    output: (left.output || 0) + (right.output || 0),
    calls: (left.calls || 0) + (right.calls || 0),
  }
  if (left.peak || left.offpeak || right.peak || right.offpeak) {
    total.peak = addBuckets(left.peak || emptyBucket(), right.peak || emptyBucket())
    total.offpeak = addBuckets(left.offpeak || emptyBucket(), right.offpeak || emptyBucket())
  }
  return total
}

function periodStart(kind, now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date(now))
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]))
  const date = new Date(`${p.year}-${p.month}-${p.day}T00:00:00+08:00`)
  if (kind === 'day') return date.getTime()
  if (kind === 'week') {
    const weekdayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday] ?? 0
    const daysSinceMonday = (weekdayIndex + 6) % 7
    return date.getTime() - daysSinceMonday * 86400000
  }
  return new Date(`${p.year}-${p.month}-01T00:00:00+08:00`).getTime()
}

function dateKey(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function pruneDays(days, today) {
  const cutoff = Date.parse(`${today}T00:00:00+08:00`) - 730 * 86400000
  for (const date of Object.keys(days)) {
    if (Date.parse(`${date}T00:00:00+08:00`) < cutoff) delete days[date]
  }
}

function periodReports(days, now = Date.now()) {
  const today = dateKey(now)
  const starts = Object.fromEntries(['day', 'week', 'month'].map(kind => [kind, dateKey(periodStart(kind, now))]))
  const result = {}
  for (const kind of ['day', 'week', 'month']) {
    const models = Object.create(null)
    for (const [date, entry] of Object.entries(days)) {
      if (date < starts[kind] || date > today) continue
      for (const [model, bucket] of Object.entries(entry.models)) {
        models[model] = addBuckets(models[model] ?? emptyBucket(), bucket)
      }
    }
    const total = Object.values(models).reduce((sum, bucket) => addBuckets(sum, bucket), emptyBucket())
    result[kind] = { start: Date.parse(`${starts[kind]}T00:00:00+08:00`), total, models }
  }
  return result
}

/** The JSON body both routes share. */
function snapshot(ledger) {
  return {
    version: LEDGER_VERSION,
    since: ledger.since,
    updatedAt: ledger.updatedAt,
    peak: ledger.buckets.peak,
    offpeak: ledger.buckets.offpeak,
    total: addBuckets(ledger.buckets.peak, ledger.buckets.offpeak),
    models: ledger.models,
    sessions: ledger.sessions,
    calls: ledger.calls.slice(-200),
    periods: periodReports(ledger.days),
    history: hasHistory(ledger.history) ? { ...ledger.history } : null,
    nowPeak: isPeakHour(new Date()),
  }
}

/** Answer one route with JSON and no caching. */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', String(Buffer.byteLength(text)))
  res.end(text)
}

/**
 * Wrap the adapter's chunk stream so each reported usage sample reaches the
 * ledger while every chunk passes through untouched.
 */
function observe(inner, absorb, route) {
  if (inner === null || typeof inner !== 'object' || typeof inner[Symbol.asyncIterator] !== 'function') return inner
  return {
    async *[Symbol.asyncIterator]() {
      for await (const chunk of inner) {
        try {
          if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage') absorb(chunk.usage, route, chunk)
        } catch {
          // A ledger failure must never interrupt a model response.
        }
        yield chunk
      }
    },
  }
}

/**
 * Host plugin body.
 * @param {object} ctx - the plugin's Cordis context.
 */
export function apply(ctx) {
  const previous = globalThis[LIVE_KEY]
  const currentHome = homeDir()
  let previousCloseOk = true
  if (previous !== undefined && typeof previous.close === 'function') {
    try { previousCloseOk = previous.close() !== false } catch { previousCloseOk = false }
  }
  const inherited = !previousCloseOk && previous?.home === currentHome ? previous : null
  const inheritedReadable = inherited !== null ? inherited.readable !== false : false

  const report = (message) => {
    try {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(`dsh-token-spend: ${message}`)
      else console.warn(`dsh-token-spend: ${message}`)
    } catch {
      // A logger that refuses must not refuse the ledger.
    }
  }

  let ledgerFileExists = (() => {
    try { fs.accessSync(ledgerPath()); return true } catch { return false }
  })()
  let loadError = null
  let ledger = inherited?.ledger ?? emptyLedger()
  if (inherited === null && ledgerFileExists) {
    try { ledger = adoptLedger(emptyLedger(), loadLedger()) } catch (error) { loadError = error }
  }
  if (inherited !== null) ledgerFileExists = true
  let storedVersion = inherited !== null ? LEDGER_VERSION : null
  if (inherited === null && ledgerFileExists && loadError === null) {
    try {
      const stored = JSON.parse(fs.readFileSync(ledgerPath(), 'utf8'))
      storedVersion = stored?.version
    } catch (error) { loadError = error }
  }
  const ledgerReadable = inherited !== null ? inheritedReadable : (!ledgerFileExists || loadError === null)
  const canMigrate = inherited === null && ledgerReadable && [5, 6].includes(storedVersion)
  let saveTimer = null
  let closed = false
  let dirty = inherited !== null ? inherited.isDirty() : (!ledgerFileExists || canMigrate)
  if (!ledgerReadable) report(`existing ledger is unreadable or has an unsupported version; keeping the original file unchanged (${loadError?.message ?? 'invalid ledger'})`)

  const schedule = () => {
    dirty = true
    if (!ledgerReadable) return
    if (saveTimer !== null) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      flush()
    }, SAVE_DELAY_MS)
    saveTimer.unref?.()
  }

  const flush = () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (!dirty) return true
    if (!ledgerReadable) return false
    // A close can race a transient filesystem failure; make one immediate retry,
    // then leave dirty set so the timer or a later close can retry again.
    if (writeLedger(ledger, report) || writeLedger(ledger, report)) {
      dirty = false
      return true
    }
    schedule()
    return false
  }

  // One-time backfill from the projection cache, then clear the live buckets so
  // only genuinely-new calls accrue from here. If an older ledger already
  // carries a projection history block, keep it untouched (idempotent).
  if (!ledgerFileExists && loadError === null && !hasHistory(ledger.history)) {
    const imported = importProjectionHistory(report)
    if (imported !== null) {
      ledger.history = imported
      ledger.buckets.peak = emptyBucket()
      ledger.buckets.offpeak = emptyBucket()
      ledger.since = imported.importedAt
      ledger.updatedAt = imported.importedAt
      dirty = true
      const total = imported.uncachedInput + imported.cacheRead + imported.cacheWrite + imported.output
      report(`imported previous spend: ${total} tokens across ${imported.sessions} sessions`)
    }
  }

  /** Add one provider-reported usage sample to its time bucket and its model bucket. */
  const seenUsageChunks = new WeakSet()
  const absorb = (usage, route, chunk) => {
    if (closed) return
    if (usage === null || typeof usage !== 'object') return
    if (chunk && typeof chunk === 'object') {
      if (seenUsageChunks.has(chunk)) return
      seenUsageChunks.add(chunk)
    }
    const now = Date.now()
    const bucket = ledger.buckets[isPeakHour(new Date(now)) ? 'peak' : 'offpeak']
    const input = count(usage.inputTokens)
    const output = count(usage.outputTokens)
    const cacheRead = count(usage.cacheReadTokens)
    const cacheWrite = count(usage.cacheWriteTokens)
    if (input + output + cacheRead + cacheWrite === 0) return

    const session = typeof route?.sessionId === 'string' ? route.sessionId : ''
    const provider = typeof route?.provider === 'string' ? route.provider : ''
    const model = typeof route?.model === 'string' ? route.model : ''

    bucket.uncachedInput += input
    bucket.cacheRead += cacheRead
    bucket.cacheWrite += cacheWrite
    bucket.output += output
    bucket.calls += 1

    // Per-model accounting so the browser half can price every model the user
    // actually ran, instead of applying one plan to the blended total.
    const rawKey = model === '' ? 'unknown' : (provider === '' ? model : `${provider}/${model}`)
    const key = validMapKey(rawKey) ? rawKey : 'unknown'
    const modelBucket = ledger.models[key] ?? (ledger.models[key] = { ...emptyBucket(), peak: emptyBucket(), offpeak: emptyBucket() })
    modelBucket.peak ??= emptyBucket()
    modelBucket.offpeak ??= emptyBucket()
    modelBucket.uncachedInput += input
    modelBucket.cacheRead += cacheRead
    modelBucket.cacheWrite += cacheWrite
    modelBucket.output += output
    modelBucket.calls += 1
    const peakNow = isPeakHour(new Date(now))
    const callBucket = { uncachedInput: input, cacheRead, cacheWrite, output, calls: 1, peak: emptyBucket(), offpeak: emptyBucket() }
    const callBand = callBucket[peakNow ? 'peak' : 'offpeak']
    callBand.uncachedInput = input
    callBand.cacheRead = cacheRead
    callBand.cacheWrite = cacheWrite
    callBand.output = output
    callBand.calls = 1
    const sessionKey = validMapKey(session) ? (session || 'unknown') : 'unknown'
    const sessionEntry = ledger.sessions[sessionKey] ?? (ledger.sessions[sessionKey] = { bucket: emptyBucket(), models: Object.create(null), updatedAt: null })
    sessionEntry.bucket = addBuckets(sessionEntry.bucket, callBucket)
    const sessionModel = sessionEntry.models[key] ?? (sessionEntry.models[key] = { ...emptyBucket(), peak: emptyBucket(), offpeak: emptyBucket() })
    sessionModel.peak ??= emptyBucket()
    sessionModel.offpeak ??= emptyBucket()
    sessionModel.uncachedInput += input
    sessionModel.cacheRead += cacheRead
    sessionModel.cacheWrite += cacheWrite
    sessionModel.output += output
    sessionModel.calls += 1
    const modelBand = modelBucket[peakNow ? 'peak' : 'offpeak']
    modelBand.uncachedInput += input
    modelBand.cacheRead += cacheRead
    modelBand.cacheWrite += cacheWrite
    modelBand.output += output
    modelBand.calls += 1
    const sessionBand = sessionModel[peakNow ? 'peak' : 'offpeak']
    sessionBand.uncachedInput += input
    sessionBand.cacheRead += cacheRead
    sessionBand.cacheWrite += cacheWrite
    sessionBand.output += output
    sessionBand.calls += 1
    sessionEntry.updatedAt = now
    ledger.calls.push({ at: now, sessionId: session || 'unknown', model: key, bucket: callBucket, peak: peakNow })
    if (ledger.calls.length > 10000) ledger.calls.splice(0, ledger.calls.length - 10000)
    const day = dateKey(now)
    pruneDays(ledger.days, day)
    const dayModels = ledger.days[day]?.models ?? (ledger.days[day] = { models: Object.create(null) }).models
    dayModels[key] = addBuckets(dayModels[key] ?? emptyBucket(), callBucket)

    if (ledger.since === null) ledger.since = now
    ledger.updatedAt = now
    schedule()
  }

  const disposers = []

  // The stream observer: `llm/stream` is a waterfall around every model call.
  const offStream = ctx.on('llm/stream', (options, next) => observe(next(), absorb, options))
  if (typeof offStream === 'function') disposers.push(offStream)

  const registerRoute = (suffix, handler) => {
    try {
      const dispose = ctx.webServer.register({ kind: 'exact', path: ROUTE_BASE + suffix, handler })
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      report(`cannot answer ${ROUTE_BASE}${suffix}: ${error?.message ?? error}`)
    }
  }

  registerRoute('/stats', (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      sendJson(res, 200, snapshot(ledger))
    } catch (error) {
      report(`cannot answer stats: ${error?.message ?? error}`)
      try { sendJson(res, 500, { error: 'failed' }) } catch { /* the response is gone */ }
    }
  })

  registerRoute('/reset', (req, res) => {
    try {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (!ledgerReadable) {
        sendJson(res, 500, { error: 'ledger is unreadable; reset was not applied' })
        return
      }
      const resetLedger = {
        ...ledger,
        buckets: { peak: emptyBucket(), offpeak: emptyBucket() },
        models: Object.create(null),
        sessions: Object.create(null),
        calls: [],
        days: Object.create(null),
        history: emptyHistory(),
        since: null,
        updatedAt: Date.now(),
      }
      if (!writeLedger(resetLedger, report)) {
        sendJson(res, 500, { error: 'reset could not be persisted' })
        return
      }
      if (saveTimer !== null) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      adoptLedger(ledger, resetLedger)
      dirty = false
      sendJson(res, 200, snapshot(ledger))
    } catch (error) {
      report(`cannot reset the ledger: ${error?.message ?? error}`)
      try { sendJson(res, 500, { error: 'failed' }) } catch { /* the response is gone */ }
    }
  })

  const close = () => {
    closed = true
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch { /* one seat may already be gone */ }
    }
    const saved = flush()
    if (saved && globalThis[LIVE_KEY] === handle) globalThis[LIVE_KEY] = undefined
    return saved
  }
  const handle = { close, ledger, home: currentHome, readable: ledgerReadable, isDirty: () => dirty }
  globalThis[LIVE_KEY] = handle

  ctx.effect(() => () => close(), 'dsh-token-spend: streams, routes, and the ledger')
  flush()
}