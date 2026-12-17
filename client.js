window.__ModuleLoader__.load({
  id: '@local/dsh-token-spend',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const useState = React.useState;
    const useEffect = React.useEffect;
    const useRef = React.useRef;
    const createPortal = require('react-dom').createPortal;

    const ROUTE_BASE = '/dsh-token-spend';
    const BUDGET_KEY = 'dsh-token-spend.budgets.v1';
    const PANEL_KEY = 'dsh-token-spend.panel.v1';

    // ---- locale ---------------------------------------------------------
    const detectZh = (documentLanguage, browserLanguage) => {
      const tag = typeof documentLanguage === 'string' ? documentLanguage : '';
      if (/^zh(-|$)/i.test(tag)) return true;
      if (tag !== '' && !/^en(-|$)/i.test(tag)) return false;
      const first = Array.isArray(browserLanguage) ? browserLanguage[0] : browserLanguage;
      return typeof first === 'string' && /^zh(-|$)/i.test(first);
    };
    const documentLanguage = typeof document !== 'undefined' ? document?.documentElement?.lang : '';
    const browserLanguage = typeof navigator !== 'undefined' ? navigator.languages || navigator.language : '';
    const zh = detectZh(documentLanguage, browserLanguage);

    const COPY = zh
      ? {
          title: 'Token 消耗',
          allModels: '全部模型合计',
          livePart: '本次运行实时',
          historyPart: '历史累计',
          modelsTitle: '各模型明细（本次运行）',
          modelsSum: '模型合计',
          total: '累计 Token',
          money: '累计费用',
          uncached: '输入（未命中）',
          cacheRead: '输入（缓存命中）',
          cacheWrite: '缓存写入',
          output: '输出',
          offpeak: '空闲时段',
          peak: '高峰时段',
          calls: '调用次数',
          historyTitle: '历史累计（本插件之前）',
          historyTokens: '历史 Token',
          historyCost: '历史费用',
          historySessions: '覆盖会话',
          importedFrom: '历史数据来自 DSH 会话投影（provider 上报的 token 用量）',
          disconnected: '连不上计量服务，稍后重试',
          reset: '清零',
          resetConfirm: '把累计清零？这个操作不会影响账本文件之外的东西。',
          resetConfirmShort: '确认清零',
          preset: '价格档',
          custom: '自定义单价（元 / 百万 tokens）',
          perM: '元/M',
          saved: '已保存',
          customHit: '输入·缓存命中',
          customMisses: '输入·未命中',
          customOutput: '输出',
          flash: 'deepseek-flash',
          pro: 'deepseek-v4-pro',
            periods: '周期报表', day: '今日', week: '本周', month: '本月', budget: '预算提醒', dailyBudget: '日预算（元）', monthlyBudget: '月预算（元）', sessionUsage: '当前会话', selectSession: '选择会话', noSession: '暂无会话用量', recentCalls: '最近调用', moveHint: '拖动此栏移动面板', resizeHint: '拖动右下角缩放', budgetReached: '预算阈值已达到', loading: '正在读取用量…', saveFailed: '设置保存失败', resetFailed: '清零失败，请重试', close: '关闭用量面板', budgetOff: '0 = 关闭',
           note: '费用是估算值：未命中输入与缓存写入按输入价计，缓存命中按命中价计，输出按输出价计。已知模型按模型档计价；未知模型按所选价格档估算。',
        }
      : {
          title: 'Token spend',
          allModels: 'all models',
          livePart: 'This run (live)',
          historyPart: 'Previous',
          modelsTitle: 'Per model (this run)',
          modelsSum: 'Model total',
          total: 'Total tokens',
          money: 'Total cost',
          uncached: 'Input (cache miss)',
          cacheRead: 'Input (cache hit)',
          cacheWrite: 'Cache write',
          output: 'Output',
          offpeak: 'Off-peak',
          peak: 'Peak',
          calls: 'Calls',
          historyTitle: 'Previous spend (before this plugin)',
          historyTokens: 'Previous tokens',
          historyCost: 'Previous cost',
          historySessions: 'Sessions covered',
          importedFrom: 'Previous data is from DSH session projections (provider-reported token usage)',
          disconnected: 'Meter unreachable; retry shortly',
          reset: 'Reset',
          resetConfirm: 'Reset the running total? This only clears the ledger file.',
          resetConfirmShort: 'Confirm reset',
          preset: 'Price plan',
          custom: 'Custom prices (per million tokens)',
          perM: '/M',
          saved: 'Saved',
          customHit: 'Input · cache hit',
          customMisses: 'Input · miss',
          customOutput: 'Output',
          flash: 'deepseek-flash',
          pro: 'deepseek-v4-pro',
            periods: 'Reports', day: 'Today', week: 'This week', month: 'This month', budget: 'Budget alerts', dailyBudget: 'Daily budget (CNY)', monthlyBudget: 'Monthly budget (CNY)', sessionUsage: 'Current session', selectSession: 'Select session', noSession: 'No session usage yet', recentCalls: 'Recent calls', moveHint: 'Drag this bar to move', resizeHint: 'Drag bottom-right to resize', budgetReached: 'Budget threshold reached', loading: 'Loading usage…', saveFailed: 'Could not save settings', resetFailed: 'Reset failed; try again', close: 'Close token spend panel', budgetOff: '0 = off',
          note: 'Costs are estimates: cache misses and writes use the input price, cache hits use the hit price, and output uses the output price. Known models use their model tier; unknown models use the selected price plan.',
        };

    // ---- pricing (CNY per 1M tokens) ------------------------------------
    // DeepSeek list prices; off-peak and peak are separate because the host
    // buckets usage by the Beijing window it was recorded in.
    const PRESETS = {
      flash: {
        label: COPY.flash,
        offpeak: { hit: 0.02, miss: 1, output: 4 },
        peak: { hit: 0.04, miss: 2, output: 8 },
      },
      pro: {
        label: COPY.pro,
        offpeak: { hit: 0.15, miss: 4.5, output: 13.5 },
        peak: { hit: 0.30, miss: 9, output: 27 },
      },
    };

    const PRICE_KEY = 'dsh-token-spend.prices.v1';

    function normPrice(price, fallback) {
      const n = Number(price);
      return typeof price === 'number' && Number.isFinite(n) && n >= 0 ? n : fallback;
    }

    function readPrices() {
      let preset = 'flash';
      let custom = { offpeak: { ...PRESETS.flash.offpeak }, peak: { ...PRESETS.flash.peak } };
      try {
        const raw = localStorage.getItem(PRICE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            preset = ['pro', 'custom'].includes(parsed.preset) ? parsed.preset : 'flash';
            if (parsed.custom && typeof parsed.custom === 'object') {
              const c = parsed.custom;
              custom = {
                offpeak: {
                  hit: normPrice(c.offpeak?.hit, PRESETS[preset === 'pro' ? 'pro' : 'flash'].offpeak.hit),
                  miss: normPrice(c.offpeak?.miss, PRESETS[preset === 'pro' ? 'pro' : 'flash'].offpeak.miss),
                  output: normPrice(c.offpeak?.output, PRESETS[preset === 'pro' ? 'pro' : 'flash'].offpeak.output),
                },
                peak: {
                  hit: normPrice(c.peak?.hit, PRESETS[preset === 'pro' ? 'pro' : 'flash'].peak.hit),
                  miss: normPrice(c.peak?.miss, PRESETS[preset === 'pro' ? 'pro' : 'flash'].peak.miss),
                  output: normPrice(c.peak?.output, PRESETS[preset === 'pro' ? 'pro' : 'flash'].peak.output),
                },
              };
            } else {
              custom = {
                offpeak: { ...PRESETS[preset === 'pro' ? 'pro' : 'flash'].offpeak },
                peak: { ...PRESETS[preset === 'pro' ? 'pro' : 'flash'].peak },
              };
            }
          }
        } else {
          custom = { offpeak: { ...PRESETS.flash.offpeak }, peak: { ...PRESETS.flash.peak } };
        }
      } catch { /* a broken store falls back to the flash plan */ }
      return { preset, custom };
    }

    function writePrices(prices) {
      try { localStorage.setItem(PRICE_KEY, JSON.stringify(prices)); } catch { /* storage may be unavailable */ }
    }

    function readBudgets() {
      const fallback = { daily: 0, monthly: 0, threshold: 0.8 };
      try {
        const raw = JSON.parse(localStorage.getItem(BUDGET_KEY) || '{}');
        if (!raw || typeof raw !== 'object') return fallback;
        const finiteNonNegative = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
        const threshold = Number(raw.threshold);
        return {
          daily: finiteNonNegative(raw.daily),
          monthly: finiteNonNegative(raw.monthly),
          threshold: Number.isFinite(threshold) ? Math.max(0.01, Math.min(1, threshold)) : fallback.threshold,
        };
      } catch { return fallback; }
    }

    // ---- formatting ------------------------------------------------------
    function formatTokens(value) {
      if (!Number.isFinite(value) || value < 0) value = 0;
      if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
      if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
      if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
      return String(Math.floor(value));
    }

    function formatMoney(yuan) {
      if (!Number.isFinite(yuan) || yuan < 0) yuan = 0;
      if (yuan < 1) return `¥${yuan.toFixed(4)}`;
      return `¥${yuan.toFixed(2)}`;
    }

    // ---- cost math -------------------------------------------------------
    function bucketCost(bucket, price) {
      if (!bucket || !price) return 0;
      const uncached = bucket.uncachedInput * (price.miss / 1_000_000);
      const read = bucket.cacheRead * (price.hit / 1_000_000);
      const write = bucket.cacheWrite * (price.miss / 1_000_000);
      const output = bucket.output * (price.output / 1_000_000);
      return uncached + read + write + output;
    }

    function snapshotCost(snap, prices) {
      if (!snap) return 0;
      return bucketCost(snap.offpeak, prices.offpeak) + bucketCost(snap.peak, prices.peak);
    }

    function bucketTokens(bucket) {
      if (!bucket) return 0;
      return bucket.uncachedInput + bucket.cacheRead + bucket.cacheWrite + bucket.output;
    }

    // ---- the widget ------------------------------------------------------
    function TokenSpend(props = {}) {
      const [snap, setSnap] = useState(null);
      const [loadFailed, setLoadFailed] = useState(false);
      const buttonRef = useRef(null);
      const closeRef = useRef(null);
      const [open, setOpen] = useState(false);
      const [priceState, setPriceState] = useState(readPrices);
      const [confirming, setConfirming] = useState(false);
      const [notice, setNotice] = useState(null);
      const rootRef = useRef(null);
      const [period, setPeriod] = useState('day');
      const [manualSessionId, setSessionId] = useState(() => {
        try { return localStorage.getItem('dsh-token-spend.selected-session') || ''; } catch { return ''; }
      });
      const [budgets, setBudgets] = useState(readBudgets);
      const [panelBox, setPanelBox] = useState(() => {
        try { const value = JSON.parse(localStorage.getItem(PANEL_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
      });
      const sessionId = typeof props.sessionId === 'string' && props.sessionId ? props.sessionId : manualSessionId;
      const dragRef = useRef(null);
      const noticeTimer = useRef(null);
      const alertRef = useRef(new Set());
      const clampBox = box => {
        const maxWidth = Math.max(1, window.innerWidth - 24);
        const maxHeight = Math.max(1, window.innerHeight - 24);
        const width = Math.min(maxWidth, Math.max(Math.min(300, maxWidth), Number.isFinite(Number(box?.width)) ? Number(box.width) : 360));
        const height = Math.min(maxHeight, Math.max(Math.min(280, maxHeight), Number.isFinite(Number(box?.height)) ? Number(box.height) : Math.min(720, maxHeight)));
        return { left: Math.max(12, Math.min(window.innerWidth - width - 12, Number.isFinite(Number(box?.left)) ? Number(box.left) : window.innerWidth - width - 16)), top: Math.max(12, Math.min(window.innerHeight - height - 12, Number.isFinite(Number(box?.top)) ? Number(box.top) : 48)), width, height };
      };
      useEffect(() => {
        const move = e => {
          const drag = dragRef.current;
          if (!drag) return;
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          const next = clampBox(drag.mode === 'move' ? { ...drag.box, left: drag.box.left + dx, top: drag.box.top + dy } : { ...drag.box, width: drag.box.width + dx, height: drag.box.height + dy });
          setPanelBox(next);
          try { localStorage.setItem(PANEL_KEY, JSON.stringify(next)); } catch {}
        };
        const up = () => { dragRef.current = null; };
        const resize = () => {
          if (!rootRef.current) return;
          const rect = rootRef.current.getBoundingClientRect();
          const next = clampBox({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
          setPanelBox(next);
          try { localStorage.setItem(PANEL_KEY, JSON.stringify(next)); } catch {}
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        window.addEventListener('resize', resize);
        return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); window.removeEventListener('resize', resize); };
      }, []);
      useEffect(() => () => { if (noticeTimer.current !== null) clearTimeout(noticeTimer.current); }, []);
      useEffect(() => {
        if (!open || !rootRef.current) return;
        const rect = rootRef.current.getBoundingClientRect();
        setPanelBox(clampBox({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }));
        const timer = setTimeout(() => closeRef.current?.focus(), 0);
        return () => clearTimeout(timer);
      }, [open]);
      const requestRef = useRef(0);
      const load = React.useCallback(async () => {
        const requestId = ++requestRef.current;
        try {
          const res = await fetch(`${ROUTE_BASE}/stats`, { cache: 'no-store', credentials: 'same-origin' });
          if (!res.ok) throw new Error(`status ${res.status}`);
          const next = await res.json();
          if (requestId !== requestRef.current) return;
          setSnap(next);
          setLoadFailed(false);
        } catch {
          if (requestId === requestRef.current) setLoadFailed(true);
        }
      }, []);

      useEffect(() => {
        let timer = null;
        load();
        timer = setInterval(load, 5000);
        return () => { if (timer !== null) clearInterval(timer); };
      }, [load]);

      useEffect(() => {
        if (!open) return;
        const onDown = (e) => {
          if (!rootRef.current?.contains(e.target) && !buttonRef.current?.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); buttonRef.current?.focus(); } };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      const flashNotice = (text, tone = 'ok') => {
        setNotice({ text, tone });
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => { noticeTimer.current = null; setNotice(null); }, 2600);
      };
      const updateBudget = (key, raw) => {
        const value = Math.max(0, Number(raw) || 0);
        const next = { ...budgets, [key]: value };
        setBudgets(next);
        try { localStorage.setItem(BUDGET_KEY, JSON.stringify(next)); } catch {}
      };

      const historyTokens = snap?.history ? bucketTokens(snap.history) : 0;
      const liveTokens = snap ? bucketTokens(snap.total) : 0;
      const customIsActive = priceState.preset === 'custom';
      const selectedPrices = customIsActive ? priceState.custom : PRESETS[priceState.preset === 'pro' ? 'pro' : 'flash'];
      const modelTier = key => {
        const name = String(key || '').split('/').pop().toLowerCase();
        if (/deepseek.*(pro|v4-pro)|(?:^|[-_])pro(?:$|[-_])/.test(name)) return 'pro';
        if (/deepseek.*(flash|v4-flash)|(?:^|[-_])flash(?:$|[-_])/.test(name)) return 'flash';
        return null;
      };
      const priceOf = (key, peak = snap?.nowPeak) => {
        const tier = modelTier(key);
        const windowKey = peak ? 'peak' : 'offpeak';
        if (customIsActive) return priceState.custom[windowKey];
        if (tier) return PRESETS[tier][windowKey];
        return PRESETS[priceState.preset === 'pro' ? 'pro' : 'flash'][windowKey];
      };
      const costForModelBucket = (bucket, key) => {
        if (!bucket) return 0;
        if (bucket.peak && bucket.offpeak) {
          const splitTotal = bucketTokens(bucket.peak) + bucketTokens(bucket.offpeak);
          if (splitTotal > 0) return bucketCost(bucket.peak, priceOf(key, true)) + bucketCost(bucket.offpeak, priceOf(key, false));
        }
        return bucketCost(bucket, priceOf(key, snap?.nowPeak));
      };
      const modelRows = Object.entries(snap?.models ?? {})
        .map(([key, bucket]) => ({ key, tokens: bucketTokens(bucket), cost: costForModelBucket(bucket, key), calls: bucket.calls || 0 }))
        .filter(row => row.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens);
      const modelsCost = modelRows.reduce((sum, row) => sum + row.cost, 0);
      const liveCost = modelRows.length ? modelsCost : snapshotCost(snap, selectedPrices);
      const historyCost = snap?.history ? bucketCost(snap.history, selectedPrices.offpeak) : 0;
      const totalTokens = historyTokens + liveTokens;
      const totalCost = historyCost + liveCost;
      const dayCost = Object.entries(snap?.periods?.day?.models ?? {}).reduce((sum, [key, bucket]) => sum + costForModelBucket(bucket, key), 0);
      const monthCost = Object.entries(snap?.periods?.month?.models ?? {}).reduce((sum, [key, bucket]) => sum + costForModelBucket(bucket, key), 0);
      const thresholdNumber = Number(budgets.threshold);
      const threshold = budgets.threshold !== '' && Number.isFinite(thresholdNumber) ? Math.max(0.01, Math.min(1, thresholdNumber)) : 0.8;
      const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const dateValues = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
      const dateKey = `${dateValues.year}-${dateValues.month}-${dateValues.day}`;
      const monthKey = `${dateValues.year}-${dateValues.month}`;
      const budgetStates = [
        ...(budgets.daily > 0 && dayCost >= budgets.daily * threshold ? [{ kind: 'daily', amount: dayCost, limit: budgets.daily, key: `daily:${dateKey}` }] : []),
        ...(budgets.monthly > 0 && monthCost >= budgets.monthly * threshold ? [{ kind: 'monthly', amount: monthCost, limit: budgets.monthly, key: `monthly:${monthKey}` }] : []),
      ];
      const budgetStatus = budgetStates.map(state => state.key).join('|');
       useEffect(() => {
        if (!budgetStates.length) return;
        let saved = {};
        try { saved = JSON.parse(localStorage.getItem('dsh-token-spend.alerts.v2') || '{}'); } catch {}
        const alerts = saved && typeof saved === 'object' ? { ...saved } : {};
        const fresh = budgetStates.filter(state => !alertRef.current.has(state.key) && !alerts[state.key]);
        if (!fresh.length) return;
        for (const state of fresh) { alertRef.current.add(state.key); alerts[state.key] = Date.now(); }
        try { localStorage.setItem('dsh-token-spend.alerts.v2', JSON.stringify(alerts)); } catch {}
        flashNotice(`${COPY.budgetReached}: ${fresh.map(state => `${state.kind} ${formatMoney(state.amount)} / ${formatMoney(state.limit)}`).join(' · ')}`);
      }, [budgetStatus, dayCost, monthCost, budgets.daily, budgets.monthly, threshold]);
      const periodData = snap?.periods?.[period] ?? { total: { calls: 0 }, models: {} };
      const periodCost = Object.entries(periodData.models ?? {}).reduce((sum, [key, bucket]) => sum + costForModelBucket(bucket, key), 0);
      const sessionData = snap?.sessions?.[sessionId];
       const sessionLabel = props.sessionId ? COPY.sessionUsage : (zh ? '所选会话' : 'Selected session');
       const sessionCost = sessionData ? Object.entries(sessionData.models ?? {}).reduce((sum, [key, bucket]) => sum + costForModelBucket(bucket, key), 0) : 0;
      const sessionCalls = (snap?.calls ?? []).filter(call => call.sessionId === sessionId).slice(-8).reverse();
      const beginDrag = (mode, e) => {
        if (!rootRef.current) return;
        e.preventDefault();
        const rect = rootRef.current.getBoundingClientRect();
        e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragRef.current = { mode, x: e.clientX, y: e.clientY, box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
      };
      const setPreset = (key) => {
        const next = { preset: key, custom: { offpeak: { ...priceState.custom.offpeak }, peak: { ...priceState.custom.peak } } };
        setPriceState(next);
        writePrices(next);
        flashNotice(COPY.saved);
      };

      const setCustom = (band, field, value) => {
        const num = Number(value);
        const next = {
          preset: 'custom',
          custom: {
            offpeak: { ...selectedPrices.offpeak },
            peak: { ...selectedPrices.peak },
          },
        };
        next.custom[band][field] = Number.isFinite(num) && num >= 0 ? num : 0;
        setPriceState(next);
        writePrices(next);
      };

      const doReset = async () => {
        setConfirming(false);
        try {
          const res = await fetch(`${ROUTE_BASE}/reset`, { method: 'POST', credentials: 'same-origin' });
          if (res.ok) {
            setSnap(await res.json());
            setLoadFailed(false);
            flashNotice(COPY.saved);
          } else {
            const body = await res.json().catch(() => null);
            flashNotice(body?.error || COPY.resetFailed, 'error');
          }
        } catch {
          flashNotice(COPY.resetFailed, 'error');
        }
      };

      const cost = formatMoney(totalCost);
      const label = snap === null ? (loadFailed ? '!' : '…') : cost;

      const row = (labelText, value) => h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' } },
        h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, labelText),
        h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, value));

      const bandBlock = (bandKey, bandLabel) => {
        const band = snap ? snap[bandKey] : null;
        const tokens = bucketTokens(band);
        const costBand = bucketCost(band, selectedPrices[bandKey]);
        return h('div', { style: { marginTop: 8 } },
          h('div', { style: { fontWeight: 600, marginBottom: 2 } }, bandLabel),
          row(COPY.uncached, formatTokens(band?.uncachedInput ?? 0)),
          row(COPY.cacheRead, formatTokens(band?.cacheRead ?? 0)),
          row(COPY.cacheWrite, formatTokens(band?.cacheWrite ?? 0)),
          row(COPY.output, formatTokens(band?.output ?? 0)),
          row(COPY.calls, String(band?.calls ?? 0)),
          h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l1, #eee)', marginTop: 4, paddingTop: 4, display: 'flex', justifyContent: 'space-between', fontWeight: 600 } },
            h('span', null, `${bandLabel} · ${formatTokens(tokens)}`),
            h('span', null, formatMoney(costBand))),
        );
      };

       const priceInput = (bandKey, field, value) => h('input', {
         type: 'number', min: '0', step: '0.01', inputMode: 'decimal', 'aria-label': (COPY.custom + ' ' + bandKey + ' ' + field), value: String(value),
        onChange: (e) => setCustom(bandKey, field, e.target.value),
        style: {
          width: 72, background: 'var(--dsw-alias-bg-layer-1, #fff)',
          color: 'var(--dsw-alias-label-primary, #222)',
          border: '1px solid var(--dsw-alias-border-l2, #ccc)', borderRadius: 6,
          padding: '3px 6px', font: 'inherit',
        },
      });

      const panel = h('div', {
        ref: rootRef, role: 'dialog', 'aria-modal': false, 'aria-label': COPY.title,
        onPointerDown: (e) => { if (e.target === e.currentTarget) return; },
        style: {
          position: 'fixed', left: panelBox.left ?? undefined, top: panelBox.top ?? 48, right: panelBox.left == null ? 16 : undefined,
          zIndex: 9000, width: panelBox.width ?? 360, height: panelBox.height ?? 'min(80vh, 720px)',
          maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 24px)', minWidth: 'min(300px, calc(100vw - 24px))', minHeight: 'min(280px, calc(100vh - 24px))', overflow: 'auto', resize: 'none', boxSizing: 'border-box',
          background: 'var(--dsw-alias-bg-overlay, #fff)',
          color: 'var(--dsw-alias-label-primary, #222)',
          border: '1px solid var(--dsw-alias-border-l1, #e3e3e3)', borderRadius: 12,
          boxShadow: '0 12px 32px rgba(0,0,0,0.18)', padding: 14, fontSize: 13,
        },
      },
        h('div', { onPointerDown: (e) => beginDrag('move', e), title: COPY.moveHint, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, cursor: 'move', touchAction: 'none', userSelect: 'none' } },
          h('div', { style: { fontWeight: 700, fontSize: 15 } }, `${COPY.title} · ${COPY.allModels}`),
          h('button', { ref: closeRef, type: 'button', 'aria-label': COPY.close, onPointerDown: e => e.stopPropagation(), onClick: () => { setOpen(false); buttonRef.current?.focus(); }, style: { border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit' } }, '×')),
        h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
          ...[['day', COPY.day], ['week', COPY.week], ['month', COPY.month]].map(([key, text]) => h('button', { key, type: 'button', onClick: () => setPeriod(key), style: { flex: 1, padding: '4px 6px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2, #ccc)', background: period === key ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'transparent', color: period === key ? '#fff' : 'inherit', cursor: 'pointer', font: 'inherit' } }, text))),
        h('div', { style: { padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1, #f7f7f7)', borderRadius: 8 } },
          row(COPY.periods, `${formatTokens(bucketTokens(periodData.total))} · ${formatMoney(periodCost)} · ${periodData.total?.calls ?? 0} ${COPY.calls}`),
          ...Object.entries(periodData.models ?? {}).map(([key, bucket]) => row(key, `${formatTokens(bucketTokens(bucket))} · ${formatMoney(costForModelBucket(bucket, key))}`))),
        h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, margin: '6px 0' } },
          COPY.selectSession,
          h('select', {
            value: sessionId, disabled: Boolean(props.sessionId),
            onChange: e => {
              const value = e.target.value;
              setSessionId(value);
              try { localStorage.setItem('dsh-token-spend.selected-session', value); } catch {}
            },
            style: { maxWidth: 210, padding: '4px 6px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2, #ccc)', background: 'var(--dsw-alias-bg-layer-1, #fff)', color: 'var(--dsw-alias-label-primary, #222)', font: 'inherit' },
          },
            h('option', { value: '' }, COPY.noSession),
            props.sessionId && !snap?.sessions?.[props.sessionId] ? h('option', { value: props.sessionId }, props.sessionId) : null,
            ...Object.entries(snap?.sessions ?? {}).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)).map(([id]) => h('option', { key: id, value: id }, id)))),
        h('div', { style: { marginTop: 8, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1, #f7f7f7)', borderRadius: 8 } },
          row(sessionLabel, `${formatTokens(bucketTokens(sessionData?.bucket))} · ${formatMoney(sessionCost)}`),
          ...sessionCalls.map((call, i) => row(`${call.model} · ${new Date(call.at).toLocaleTimeString()}`, `${formatTokens(bucketTokens(call.bucket))} tokens`))),
        h('div', { style: { marginTop: 10, padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l1, #eee)', borderRadius: 8 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, COPY.budget),
          ...[['daily', COPY.dailyBudget], ['monthly', COPY.monthlyBudget]].map(([key, text]) => h('label', { key, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 } }, text, h('input', { type: 'number', min: 0, step: '0.1', value: budgets[key] || '', placeholder: COPY.budgetOff, onChange: e => updateBudget(key, e.target.value), style: { width: 90, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--dsw-alias-border-l2, #ccc)', font: 'inherit' } }))),
          h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 5 } }, zh ? '提醒阈值（%）' : 'Alert threshold (%)', h('input', { type: 'number', min: 1, max: 100, value: Math.round((budgets.threshold ?? 0.8) * 100), onChange: e => updateBudget('threshold', Math.max(0.01, Math.min(1, Number(e.target.value) / 100))), style: { width: 90, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--dsw-alias-border-l2, #ccc)', font: 'inherit' } }))),

        h('div', { style: { display: 'flex', justifyContent: 'flex-end', margin: '8px 0 2px' } },
          h('button', { type: 'button', title: COPY.resetConfirm, onClick: () => { if (confirming) doReset(); else setConfirming(true); }, style: { background: 'transparent', border: '1px solid var(--dsw-alias-border-l2, #ccc)', color: confirming ? 'var(--dsw-alias-state-error-primary, #c00)' : 'var(--dsw-alias-label-secondary, #666)', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', font: 'inherit' } }, confirming ? COPY.resetConfirmShort : COPY.reset)),

        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', borderBottom: '1px solid var(--dsw-alias-border-l1, #eee)', paddingBottom: 8 } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.total),
          h('span', { style: { fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, formatTokens(totalTokens))),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 6 } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.money),
          h('span', { style: { fontSize: 18, fontWeight: 700, color: 'var(--dsw-alias-brand-primary, #247bbf)', fontVariantNumeric: 'tabular-nums' } }, cost)),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--dsw-alias-label-secondary, #999)', marginTop: 2 } },
          h('span', null, `${COPY.historyPart} ${formatTokens(historyTokens)} · ${formatMoney(historyCost)}`),
          h('span', null, `${COPY.livePart} ${formatTokens(liveTokens)} · ${formatMoney(liveCost)}`)),

        snap?.history ? h('div', { style: { marginTop: 10, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1, #f7f7f7)', borderRadius: 8 } },
          h('div', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-secondary, #888)', marginBottom: 2 } }, COPY.historyTitle),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' } },
            h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.historyCost),
            h('span', { style: { fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, formatMoney(historyCost))),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' } },
            h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.historyTokens),
            h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, formatTokens(historyTokens))),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' } },
            h('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.historySessions),
            h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, String(snap?.history?.sessions ?? 0))),
          h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #999)', marginTop: 4 } }, COPY.importedFrom)) : null,

        modelRows.length > 0 ? h('div', { style: { marginTop: 10 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4, color: 'var(--dsw-alias-label-secondary, #888)' } }, COPY.modelsTitle),
          ...modelRows.map(row => h('div', {
            key: row.key,
            style: { display: 'flex', justifyContent: 'space-between', gap: 8, padding: '3px 0', fontSize: 12 },
          },
            h('span', {
              title: row.key,
              style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200, opacity: 0.85 },
            }, row.key),
            h('span', { style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
              `${formatTokens(row.tokens)} · ${formatMoney(row.cost)}`))),
          h('div', { style: { display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--dsw-alias-border-l1, #eee)', marginTop: 4, paddingTop: 4, fontWeight: 600 } },
            h('span', null, COPY.modelsSum),
            h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `${formatTokens(liveTokens)} · ${formatMoney(modelsCost)}`))) : null,

        bandBlock('offpeak', COPY.offpeak),
        bandBlock('peak', COPY.peak),

        h('div', { style: { marginTop: 12 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, COPY.preset),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', {
              type: 'button', 'aria-pressed': priceState.preset === 'flash', onClick: () => setPreset('flash'),
              style: {
                flex: 1, padding: '4px 8px', borderRadius: 6, cursor: 'pointer', font: 'inherit',
                background: priceState.preset === 'flash' ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-bg-layer-1, #fff)',
                color: priceState.preset === 'flash' ? '#fff' : 'var(--dsw-alias-label-primary, #222)',
                border: '1px solid var(--dsw-alias-border-l2, #ccc)',
              },
            }, PRESETS.flash.label),
            h('button', {
              type: 'button', 'aria-pressed': priceState.preset === 'pro', onClick: () => setPreset('pro'),
              style: {
                flex: 1, padding: '4px 8px', borderRadius: 6, cursor: 'pointer', font: 'inherit',
                background: priceState.preset === 'pro' ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-bg-layer-1, #fff)',
                color: priceState.preset === 'pro' ? '#fff' : 'var(--dsw-alias-label-primary, #222)',
                border: '1px solid var(--dsw-alias-border-l2, #ccc)',
              },
            }, PRESETS.pro.label))),

        h('div', { style: { marginTop: 10 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, COPY.custom),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 8px', alignItems: 'center' } },
            h('span', null, `${COPY.customHit} (${COPY.offpeak}/${COPY.peak}) ${COPY.perM}`),
            h('span', { style: { display: 'flex', gap: 4 } },
              priceInput('offpeak', 'hit', selectedPrices.offpeak.hit),
              priceInput('peak', 'hit', selectedPrices.peak.hit)),
            h('span', null, `${COPY.customMisses} (${COPY.offpeak}/${COPY.peak}) ${COPY.perM}`),
            h('span', { style: { display: 'flex', gap: 4 } },
              priceInput('offpeak', 'miss', selectedPrices.offpeak.miss),
              priceInput('peak', 'miss', selectedPrices.peak.miss)),
            h('span', null, `${COPY.customOutput} (${COPY.offpeak}/${COPY.peak}) ${COPY.perM}`),
            h('span', { style: { display: 'flex', gap: 4 } },
              priceInput('offpeak', 'output', selectedPrices.offpeak.output),
              priceInput('peak', 'output', selectedPrices.peak.output)))),

        loadFailed ? h('div', { role: 'status', 'aria-live': 'polite', style: { marginTop: 8, color: 'var(--dsw-alias-state-error-primary, #c00)' } }, COPY.disconnected) : null,
        h('div', { style: { marginTop: 10, fontSize: 11, color: 'var(--dsw-alias-label-secondary, #999)', lineHeight: 1.5 } }, COPY.note),
        h('div', { style: { position: 'sticky', bottom: -14, display: 'flex', justifyContent: 'flex-end', margin: '8px -14px -14px', padding: '4px 6px', background: 'var(--dsw-alias-bg-overlay, #fff)', borderTop: '1px solid var(--dsw-alias-border-l1, #e3e3e3)' } },
          h('button', { type: 'button', title: COPY.resizeHint, 'aria-label': COPY.resizeHint, onPointerDown: e => beginDrag('resize', e), style: { cursor: 'nwse-resize', touchAction: 'none', userSelect: 'none', border: 0, borderRadius: 5, padding: '3px 8px', background: 'transparent', color: 'var(--dsw-alias-label-secondary, #888)', font: 'inherit' } }, '⤢')),
        notice ? h('div', { role: 'status', 'aria-live': 'polite', style: { marginTop: 8, color: notice.tone === 'error' ? 'var(--dsw-alias-state-error-primary, #c00)' : 'var(--dsw-alias-state-success-primary, #090)' } }, notice.text) : null,
      );

      const button = h('button', {
        ref: buttonRef,
        type: 'button',
        title: `${COPY.title} — ${COPY.allModels}: ${formatTokens(totalTokens)} tokens · ${cost}`,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        onClick: () => setOpen(value => !value),
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6,
          background: 'transparent', border: '1px solid var(--dsw-alias-border-l2, #ccc)',
          borderRadius: 8, padding: '2px 10px', cursor: 'pointer',
          color: 'var(--dsw-alias-label-primary, #222)',
          fontVariantNumeric: 'tabular-nums', fontSize: 12, lineHeight: 1.5,
        },
      },
        h('span', { style: { opacity: 0.75 } }, formatTokens(totalTokens)),
        h('span', { style: { opacity: 0.35 } }, '·'),
        h('span', { style: { fontWeight: 600 } }, label));

      return h('span', null, button, open ? createPortal(panel, document.body) : null);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'dsh-token-spend',
          order: 30,
          label: () => COPY.title,
        }, TokenSpend));
      },
    };
  },
});