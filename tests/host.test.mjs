import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { apply } from '../index.js'

const originalHome = process.env.DSH_HOME
const createdDirs = new Set()
const handles = new Set()

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-token-spend-host-'))
  createdDirs.add(dir)
  process.env.DSH_HOME = dir
  return dir
}

function readLedger(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'token-spend', 'ledger.json'), 'utf8'))
}

function createHarness() {
  const routes = new Map()
  let streamListener
  let disposer
  const ctx = {
    logger: { warn() {} },
    on(name, listener) {
      assert.equal(name, 'llm/stream')
      streamListener = listener
      return () => { streamListener = undefined }
    },
    webServer: {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    effect(factory) {
      disposer = factory()
    },
  }
  apply(ctx)
  const handle = globalThis[Symbol.for('dsh-token-spend.live')]
  handles.add(handle)
  return {
    handle,
    routes,
    close() {
      try { disposer?.() } finally { handles.delete(handle) }
    },
    async emit(usage, route = {}, chunk = { type: 'usage', usage }) {
      assert.equal(typeof streamListener, 'function', 'Host stream listener should be registered')
      const iterable = streamListener(route, () => (async function* () { yield chunk })())
      for await (const yielded of iterable) assert.equal(yielded, chunk)
    },
    async emitNested(usage, route = {}) {
      assert.equal(typeof streamListener, 'function', 'Host stream listener should be registered')
      const chunk = { type: 'usage', usage }
      const inner = streamListener(route, () => (async function* () { yield chunk })())
      const outer = streamListener(route, () => inner)
      for await (const yielded of outer) assert.equal(yielded, chunk)
    },
    stats() {
      let body
      const res = { setHeader() {}, end(value) { body = JSON.parse(value) } }
      routes.get('/dsh-token-spend/stats')({ method: 'GET' }, res)
      return body
    },
    reset() {
      let body
      let status
      const res = { setHeader() {}, set statusCode(value) { status = value }, end(value) { body = JSON.parse(value) } }
      routes.get('/dsh-token-spend/reset')({ method: 'POST' }, res)
      return { body, status }
    },
  }
}

beforeEach(() => { makeHome() })
afterEach(() => {
  for (const handle of handles) {
    try { handle.close() } catch {}
  }
  handles.clear()
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true })
  createdDirs.clear()
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
})
test('does not schedule writes for an unreadable ledger', async () => {
  const home = process.env.DSH_HOME
  const file = path.join(home, 'token-spend', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{broken json')
  const harness = createHarness()
  try {
    await harness.emit({ inputTokens: 3 }, { sessionId: 'broken', model: 'flash' })
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken json')
    assert.equal(harness.stats().total.uncachedInput, 3)
  } finally { harness.close() }
})
test('does not overwrite a corrupt ledger after a hot replacement', async () => {
  const home = process.env.DSH_HOME
  const file = path.join(home, 'token-spend', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{broken json')
  const first = createHarness()
  try {
    await first.emit({ inputTokens: 4 }, { sessionId: 'broken', model: 'flash' })
    first.close()
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken json')
    const second = createHarness()
    try {
      await second.emit({ inputTokens: 5 }, { sessionId: 'broken', model: 'flash' })
      second.close()
      assert.equal(fs.readFileSync(file, 'utf8'), '{broken json')
    } finally { second.close() }
  } finally { first.close() }
})
test('handles prototype-like model and session identifiers safely', async () => {
  const harness = createHarness()
  try {
    await harness.emit({ inputTokens: 2 }, { sessionId: 'toString', provider: '', model: 'toString' })
    const stats = harness.stats()
    assert.equal(stats.models.toString.uncachedInput, 2)
    assert.equal(stats.sessions.toString.bucket.uncachedInput, 2)
    assert.equal(stats.periods.day.models.toString.uncachedInput, 2)
  } finally { harness.close() }
})
test('counts independent equal-usage chunks twice and collapses a nested echo once', async () => {
  const harness = createHarness()
  const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 }
  try {
    await harness.emit(usage, { sessionId: 's-1', provider: 'relay', model: 'deepseek-flash' })
    await harness.emit(usage, { sessionId: 's-1', provider: 'relay', model: 'deepseek-flash' })
    await harness.emitNested(usage, { sessionId: 's-1', provider: 'relay', model: 'deepseek-flash' })
    const stats = harness.stats()
    assert.equal(stats.total.calls, 3)
    assert.equal(stats.total.uncachedInput, 30)
    assert.equal(stats.models['relay/deepseek-flash'].calls, 3)
    assert.equal(stats.sessions['s-1'].bucket.calls, 3)
    assert.equal(stats.calls.length, 3)
    assert.equal(stats.periods.day.total.calls, 3)
    assert.equal(stats.periods.day.models['relay/deepseek-flash'].calls, 3)
  } finally { harness.close() }
})

test('period report remains complete after recent-call detail cap', async () => {
  const harness = createHarness()
  try {
    const usage = { inputTokens: 1, outputTokens: 0 }
    for (let i = 0; i < 10005; i++) await harness.emit(usage, { sessionId: 'bulk', model: 'flash' })
    const stats = harness.stats()
    assert.equal(stats.calls.length, 200)
    assert.equal(stats.periods.day.total.calls, 10005)
    assert.equal(stats.periods.day.total.uncachedInput, 10005)
  } finally { harness.close() }
})

test('migrates v5 and v6 global totals/history and recovers daily bands from legacy calls', async () => {
  const home = process.env.DSH_HOME
  const ledgerFile = path.join(home, 'token-spend', 'ledger.json')
  for (const version of [5, 6]) {
    const legacy = {
      version, since: 123, updatedAt: 456,
      buckets: { peak: { uncachedInput: 40, calls: 2 }, offpeak: { output: 8, calls: 1 } },
      models: { flash: { uncachedInput: 40, output: 8, calls: 3, peak: { uncachedInput: 40, calls: 2 } } },
      sessions: {}, history: { uncachedInput: 7, output: 3, sessions: 1, source: 'old', importedAt: 122 },
      calls: [{ at: Date.parse('2026-12-13T10:00:00+08:00'), sessionId: 'legacy', model: 'flash', peak: true,
        bucket: { uncachedInput: 40, calls: 1 } }],
    }
    fs.mkdirSync(path.dirname(ledgerFile), { recursive: true })
    fs.writeFileSync(ledgerFile, JSON.stringify(legacy))
    const harness = createHarness()
    try {
      const stats = harness.stats()
      assert.equal(stats.version, 7)
      assert.equal(stats.total.uncachedInput, 40)
      assert.equal(stats.total.output, 8)
      assert.equal(stats.history.uncachedInput, 7)
      assert.equal(stats.periods.month.total.uncachedInput, 40)
      assert.equal(stats.periods.week.total.uncachedInput, 0)
      const migratedDay = harness.handle.ledger.days['2026-12-13']
      assert.equal(migratedDay.models.flash.peak.uncachedInput, 40)
      assert.equal(migratedDay.models.flash.offpeak.uncachedInput, 0)
      assert.equal(readLedger(home).version, 7)
    } finally { harness.close() }
    fs.rmSync(ledgerFile, { force: true })
  }
})

test('keeps v6 legacy model totals when new per-band counters are first added', async () => {
  const home = process.env.DSH_HOME
  const file = path.join(home, 'token-spend', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    version: 6, buckets: { peak: { uncachedInput: 11, calls: 1 }, offpeak: {} },
    models: { flash: { uncachedInput: 11, calls: 1 } }, sessions: {}, calls: [], history: null,
  }))
  const harness = createHarness()
  try {
    await harness.emit({ inputTokens: 2 }, { sessionId: 'new', model: 'flash' })
    const stats = harness.stats()
    assert.equal(stats.total.uncachedInput, 13)
    assert.equal(stats.models.flash.uncachedInput, 13)
  } finally { harness.close() }
})

test('uses Beijing Monday/week boundary and Sunday belongs to prior week', async () => {
  const realDate = Date
  let now = realDate.parse('2026-12-13T23:59:00+08:00')
  class FakeDate extends realDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  const harness = createHarness()
  try {
    globalThis.Date = FakeDate
    await harness.emit({ inputTokens: 3 }, { sessionId: 'previous-sunday', model: 'flash' })
    assert.equal(harness.stats().periods.week.start, realDate.parse('2026-12-07T00:00:00+08:00'))
    now = realDate.parse('2026-12-14T00:01:00+08:00')
    await harness.emit({ inputTokens: 4 }, { sessionId: 'monday', model: 'flash' })
    const mondayStats = harness.stats()
    assert.equal(mondayStats.periods.week.start, realDate.parse('2026-12-14T00:00:00+08:00'))
    assert.equal(mondayStats.periods.week.total.uncachedInput, 4)
    assert.equal(mondayStats.periods.day.total.uncachedInput, 4)
    now = realDate.parse('2026-12-20T23:59:00+08:00')
    await harness.emit({ inputTokens: 6 }, { sessionId: 'sunday', model: 'flash' })
    const sundayStats = harness.stats()
    assert.equal(sundayStats.periods.week.start, realDate.parse('2026-12-14T00:00:00+08:00'))
    assert.equal(sundayStats.periods.week.total.uncachedInput, 10)
    assert.equal(sundayStats.periods.day.total.uncachedInput, 6)
    assert.equal(harness.handle.ledger.days['2026-12-14'].models.flash.uncachedInput, 4)
    assert.equal(harness.handle.ledger.days['2026-12-20'].models.flash.uncachedInput, 6)
  } finally { globalThis.Date = realDate; harness.close() }
})

test('reset persists and restart does not re-import projection cache', async () => {
  const home = process.env.DSH_HOME
  const projection = path.join(home, 'storages', 'session_projcache', 'sessions')
  fs.mkdirSync(projection, { recursive: true })
  fs.writeFileSync(path.join(projection, 'old.json'), JSON.stringify({ record: { rows: { tokenUsage: { val: { totals: { uncachedInputTokens: 99 } } } } } }))
  // New install imports the projection once.
  const first = createHarness()
  try {
    assert.equal(first.stats().history.uncachedInput, 99)
    const reset = first.reset().body
    assert.equal(reset.total.uncachedInput, 0)
    assert.equal(readLedger(home).history.uncachedInput, 0)
  } finally { first.close() }
  const restarted = createHarness()
  try { assert.equal(restarted.stats().history, null) }
  finally { restarted.close() }
})

test('leaves unknown-version and corrupt ledger files unchanged', () => {
  const home = process.env.DSH_HOME
  const file = path.join(home, 'token-spend', 'ledger.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  for (const original of ['{broken json', JSON.stringify({ version: 999, marker: 'keep' })]) {
    fs.writeFileSync(file, original)
    const harness = createHarness()
    try {
      assert.equal(fs.readFileSync(file, 'utf8'), original)
      const resetResult = harness.reset()
      assert.equal(resetResult.status, 500)
      assert.equal(fs.readFileSync(file, 'utf8'), original)
      assert.equal(harness.stats().total.uncachedInput, 0)
    } finally { harness.close() }
  }
})

test('retries failed writes and persists dirty ledger on close', async () => {
  const home = process.env.DSH_HOME
  const file = path.join(home, 'token-spend', 'ledger.json')
  const harness = createHarness()
  const realWrite = fs.writeFileSync
  let failed = false
  try {
    await harness.emit({ inputTokens: 13 }, { sessionId: 'retry', model: 'flash' })
    // The initial migration flush already wrote the file. Fail one subsequent temp write.
    fs.writeFileSync = function (target, ...args) {
      if (!failed && String(target).endsWith('ledger.json.tmp')) { failed = true; throw new Error('simulated write failure') }
      return realWrite.call(this, target, ...args)
    }
     const resetResult = harness.reset()
     assert.equal(resetResult.status, 500)
     assert.equal(resetResult.body.error, 'reset could not be persisted')
    assert.ok(failed)
    fs.writeFileSync = realWrite
    harness.close()
    assert.equal(readLedger(home).buckets.peak.uncachedInput + readLedger(home).buckets.offpeak.uncachedInput, 13)
  } finally { fs.writeFileSync = realWrite; harness.close() }
})
