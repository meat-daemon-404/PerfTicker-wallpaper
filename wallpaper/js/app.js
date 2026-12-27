/* PerfTicker 壁纸 · 主程序
 * - 自动发现本地数据桥（127.0.0.1:51789 起顺延 20 个端口）
 * - 连接失败时进入「离线演示」合成数据，保证壁纸永不空白
 * - Canvas 全屏自绘，随分辨率自适应
 */
(function () {
  const PT = window.PT, C = PT.C, F = PT.font;

  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');

  const S = {
    hello: null, tick: null, connected: false,
    sel: '000002', period: 5000,
    hist: [], clock: Date.now(), demo: null,
    base: null, failCount: 0, lastHistAt: 0, historyRequest: 0, ws: null
  };

  /* ── 数据桥客户端 ─────────────────────────────── */
  const PORTS = [];
  for (let p = 51789; p <= 51808; p++) PORTS.push(p);

  function withTimeout(url, ms, read) {
    const ctl = new AbortController();
    const id = setTimeout(() => ctl.abort(), ms || 1200);
    const request = fetch(url, { cache: 'no-store', signal: ctl.signal });
    return (read ? request.then(read) : request).finally(() => clearTimeout(id));
  }

  async function discover() {
    for (const p of PORTS) {
      const base = 'http://127.0.0.1:' + p;
      try {
        // 探测超时覆盖响应头和正文，超时后继续试下一个本地端口。
        const hello = await withTimeout(base + '/api/hello', 450, r => {
          if (!r.ok) throw new Error('bad ' + r.status);
          return r.json();
        });
        // 其它本地程序也可能在这个端口返回 JSON；只接受数据桥自报的应用名。
        if (!hello || hello.app !== 'PerfTicker') continue;
        S.base = base; S.hello = hello; S.failCount = 0;
        connectWS(base);
        return;
      } catch (e) { /* 该端口无桥，试下一个 */ }
    }
    S.connected = false;
  }

  // 刚连接 WebSocket 时，首个 HTTP 请求仍可能在途。按发起顺序丢弃迟到的快照。
  let tickSequence = 0, lastTickSequence = 0;

  // 桥每秒推帧；暂停或慢采样时 t 可以重复，按有效帧到达时间判断。
  const STALE_MS = 5000, POLL_TIMEOUT_MS = 1500, HISTORY_TIMEOUT_MS = 2000;
  let lastTickAt = null, lastPushAt = null;

  function recent(at, limit = STALE_MS) {
    const now = Date.now();
    return at !== null && now >= at && now - at < limit;
  }

  function validTick(tick) {
    return tick && Number.isInteger(tick.t) && tick.t >= 0;
  }

  function clearTick() {
    S.connected = false; S.tick = null;
    S.hist = []; S.lastHistAt = 0; S.historyRequest++;
  }

  // hello 只代表握手时的选择；原生面板切换标的或周期后，以当前快照为准。
  function applyTick(tick, sequence, pushed) {
    if (sequence < lastTickSequence) return;
    lastTickSequence = sequence;
    const code = (tick.selected && tick.selected.code) || (S.hello && S.hello.selected) || S.sel;
    const period = tick.periodMs || (S.hello && S.hello.periodMs) || S.period;
    const changed = code !== S.sel || period !== S.period;
    S.sel = code; S.period = period;
    S.tick = tick; S.connected = true; S.failCount = 0; S.clock = Date.now();
    lastTickAt = S.clock;
    if (pushed) lastPushAt = S.clock;
    if (changed) S.hist = [];
    if (changed || S.clock - S.lastHistAt > 4000) {
      S.lastHistAt = S.clock;
      pollHistory();
    }
  }

  async function pollTick() {
    if (S.ws && S.ws.readyState === 1 && lastPushAt !== null) {
      if (recent(lastPushAt)) return;
      // 连接仍为 OPEN 也可能已停推。先退回 HTTP，不等旧连接关闭。
      closeSocket();
    }
    const sequence = ++tickSequence, startedAt = Date.now();
    try {
      // 响应头先到、正文卡住时也要中止；后台恢复后不能接纳过期快照。
      const tick = await withTimeout(S.base + '/api/tick', POLL_TIMEOUT_MS, r => {
        if (!r.ok) throw new Error('bad ' + r.status);
        return r.json();
      });
      if (!validTick(tick) || !recent(startedAt, POLL_TIMEOUT_MS)) throw new Error('missing or expired tick');
      applyTick(tick, sequence);
    } catch (e) {
      if (sequence < lastTickSequence) return;
      lastTickSequence = sequence;
      S.failCount++;
      if (S.failCount >= 2) {
        lastTickSequence = ++tickSequence;
        S.base = null;
        clearTick();
        closeSocket();
      }
    }
  }

  async function pollHistory() {
    if (!S.base) return;
    const request = ++S.historyRequest, startedAt = Date.now();
    try {
      const url = S.base + '/api/history?code=' + encodeURIComponent(S.sel) + '&period=' + S.period;
      const h = await withTimeout(url, HISTORY_TIMEOUT_MS, r => {
        if (!r.ok) throw new Error('bad ' + r.status);
        return r.json();
      });
      // 后台恢复时响应可能先于超时回调，不能接纳过期历史。
      if (!recent(startedAt, HISTORY_TIMEOUT_MS)) return;
      // 快速 A → B → A 后，第一次 A 的迟到结果也不能覆盖新图。
      if (request !== S.historyRequest || h.code !== S.sel || h.period !== S.period) return;
      S.hist = h.candles || [];
    } catch (e) { }
  }

  /* WebSocket 推送（优先通道）：连上后服务端每 1s 推 tick；断开自动重连并回退 HTTP 轮询 */
  function detachSocket(ws) {
    if (S.ws !== ws) return;
    S.ws = null; lastPushAt = null;
    document.documentElement.setAttribute('data-ws', '0');
    if (S.base) setTimeout(() => { if (!S.ws && S.base) connectWS(S.base); }, 3000);
  }

  function closeSocket() {
    const ws = S.ws;
    if (!ws) return;
    detachSocket(ws);
    try { ws.close(); } catch (e) { }
  }

  function connectWS(base) {
    try {
      if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
      const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
      S.ws = ws; lastPushAt = null;
      ws.onopen = () => {
        if (S.ws !== ws) return;
        document.documentElement.setAttribute('data-ws', '1');
      };
      ws.onmessage = (ev) => {
        if (S.ws !== ws) return;
        // 恢复后台页面时，旧连接排队的消息也可能比定时器先到。
        if (lastPushAt !== null && !recent(lastPushAt)) { closeSocket(); return; }
        let obj; try { obj = JSON.parse(ev.data); } catch (e) { return; }
        if (obj && obj.app) {
          S.hello = obj;
          return;
        }
        if (validTick(obj)) applyTick(obj, ++tickSequence, true);
      };
      ws.onclose = () => detachSocket(ws);
      ws.onerror = () => { try { ws.close(); } catch (e) { } };
    } catch (e) { S.ws = null; }
  }

  /* ── 离线演示数据 ─────────────────────────────── */
  const DEMO_DEFS = [
    { code: '000001', name: 'CPU 综合指数', unit: 'GHz', decimals: 2, base: 3.62, vol: 0.18 },
    { code: '000002', name: 'CPU 负载', unit: '%', decimals: 1, base: 16, vol: 7 },
    { code: '000003', name: '内存占用', unit: '%', decimals: 1, base: 51, vol: 1.2 }
  ];
  const PROC_NAMES = ['chrome.exe', 'Code.exe', 'dwm.exe', 'explorer.exe', 'msedge.exe', 'WeChat.exe',
    'cs2.exe', 'Discord.exe', 'svchost.exe', 'System', 'QQ.exe', 'Steam.exe', 'python.exe',
    'SearchIndexer.exe', 'RuntimeBroker.exe', 'Taskmgr.exe', 'conhost.exe', 'lsass.exe',
    'OneDrive.exe', 'CloudMusic.exe', 'nvcontainer.exe', 'audiodg.exe', 'Spoolsv.exe', 'fontdrvhost.exe'];
  const TAPE_TEXTS = [
    ['核心 08 频率拉升 +120MHz', 'up'], ['内存占用突破 55%', 'warn'], ['GPU 温度 61°C', 'gold'],
    ['磁盘写入 96 MB/s', 'cyan'], ['网络下行 12.4 MB/s', 'blue'], ['上下文切换回落', 'dim'],
    ['CPU 负载走低 -4.2%', 'down'], ['进程 chrome.exe 占用上升', 'warn'], ['营收速率 ¥0.42/时', 'gold']
  ];

  const Demo = {
    procs: [], tape: [], candles: [],
    init() {
      const t = { t: 0, wall: 0, cpuName: 'Demo CPU', intervalMs: 1000, periodMs: 5000, redUp: true };
      t.metrics = DEMO_DEFS.map(d => {
        const spark = [];
        for (let i = 0; i < 60; i++) spark.push(d.base * (1 + (Math.random() - 0.5) * d.vol * 0.1));
        return { code: d.code, name: d.name, unit: d.unit, decimals: d.decimals,
          value: d.base, prev: d.base, open: d.base, chg: 0, chgPct: 0, chgText: '+0.00', spark,
          highPct: 0, lowPct: 0 };
      });
      t.coresPct = Array.from({ length: 24 }, () => 6 + Math.random() * 12);
      t.coresMHz = t.coresPct.map(v => 1800 + v * 40);
      t.gpu = { ok: true, name: 'Demo GPU', nvml: true, util: 8, memUtil: 2, clock: 300, temp: 46, power: 15 };
      t.mem = { used: 16, total: 32, pct: 51, pageUsed: 21, pageTotal: 57 };
      this.procs = PROC_NAMES.map((n, i) => ({
        pid: 1000 + i * 37, name: n, cpu: Math.random() * 8, gpu: Math.random() * 3,
        mem: 40 + Math.random() * 900, threads: 4 + ((Math.random() * 40) | 0),
        handles: 100 + ((Math.random() * 2000) | 0), cpuNorm: 0, delta: 0
      }));
      t.procs = 180;
      t.econ = { on: true, total: 0.37, rate: 0.42, peak: 0.61, parts: [
        { name: 'CPU综合', load: 18, net: 3.1, total: 0.12, full: 22 },
        { name: 'GPU引擎', load: 6, net: 1.2, total: 0.09, full: 30 },
        { name: '内存', load: 51, net: 2.4, total: 0.05, full: 12 },
        { name: '磁盘IO', load: 3, net: 0.8, total: 0.04, full: 7.2 },
        { name: '网络', load: 2, net: 0.6, total: 0.07, full: 7.2 }
      ] };
      this.tick = t;
      this.updateCandles();
      S.demo = t;
    },
    step() {
      const t = this.tick; t.t++; t.wall += 1;
      // 指标随机游走
      for (const d of DEMO_DEFS) {
        const m = t.metrics.find(x => x.code === d.code);
        const drift = (Math.random() - 0.5) * d.vol;
        m.value = Math.max(0, m.value + drift);
        m.chg = m.value - m.open;
        m.chgPct = m.open ? m.chg / m.open * 100 : 0;
        m.chgText = (m.chg >= 0 ? '+' : '') + m.chg.toFixed(d.decimals) + '  ' + (m.chgPct >= 0 ? '+' : '') + m.chgPct.toFixed(2) + '%';
        m.highPct = Math.max(m.highPct || 0, m.chgPct);
        m.lowPct = Math.min(m.lowPct || 0, m.chgPct);
        m.spark.push(m.value); if (m.spark.length > 60) m.spark.shift();
      }
      // 核心
      t.coresPct = t.coresPct.map(v => PT.clamp(v + (Math.random() - 0.5) * 14, 2, 98));
      t.coresMHz = t.coresPct.map(v => 1200 + v * 42);
      t.cpu = t.coresPct.reduce((a, b) => a + b, 0) / t.coresPct.length;
      t.gpu.util = PT.clamp(t.gpu.util + (Math.random() - 0.5) * 6, 0, 100);
      t.mem.pct = PT.clamp(t.mem.pct + (Math.random() - 0.5) * 0.6, 30, 90);
      t.mem.used = t.mem.total * t.mem.pct / 100;
      // 进程
      for (const p of this.procs) { p.cpu = PT.clamp(p.cpu + (Math.random() - 0.5) * p.cpu * 0.5 + Math.random() * 0.4, 0, 100); p.gpu = PT.clamp(p.gpu + (Math.random() - 0.5) * 1.5, 0, 100); }
      t.book = this.procs.slice().sort((a, b) => b.cpu - a.cpu).slice(0, 30);
      // 事件
      if (Math.random() < 0.6) {
        const e = TAPE_TEXTS[(Math.random() * TAPE_TEXTS.length) | 0];
        const d = new Date();
        this.tape.unshift({ time: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0'), text: e[0], color: e[1] });
        if (this.tape.length > 30) this.tape.pop();
      }
      t.tape = this.tape;
      // 营收累加
      const dt = 1;
      let sum = 0;
      for (const p of t.econ.parts) { p.load = PT.clamp(p.load + (Math.random() - 0.5) * 4, 0, 100); p.net = p.full * Math.pow(p.load / 100, 1.7) * 0.9; sum += p.net; }
      t.econ.total = (t.econ.total || 0) + sum * dt / 3600;
      t.econ.rate = sum;
      t.econ.peak = Math.max(t.econ.peak || 0, t.econ.rate);
      this.updateCandles();
    },
    updateCandles() {
      const t = this.tick;
      const metric = t.metrics.find(x => x.code === S.sel) || t.metrics[1];
      const period = Number.isSafeInteger(S.period) && S.period > 0 ? S.period : 5000;
      const reset = this.candles.length === 0 || t.selected.code !== metric.code || t.periodMs !== period;
      t.selected = Object.assign({}, metric);
      t.periodMs = period;

      // 只有模拟采样更新K线；重绘不能改变已完成的模拟历史。
      const n = 60, close = metric.value, bucket = Math.floor(Date.now() / period) * period;
      const volume = () => 20000 + Math.random() * 90000;
      if (reset) {
        const out = [];
        let price = close * 0.995;
        for (let i = 0; i < n; i++) {
          const o = price;
          price = i === n - 1 ? close : Math.max(0.01, price + (Math.random() - 0.5) * close * 0.012);
          const h = Math.max(o, price) * (1 + Math.random() * 0.004);
          const l = Math.min(o, price) * (1 - Math.random() * 0.004);
          out.push({ t: bucket - (n - 1 - i) * period, o, h, l, c: price, v: volume() });
        }
        this.candles = out;
        return;
      }

      const last = this.candles[this.candles.length - 1];
      const v = volume() * Math.min(1, 1000 / period);
      if (bucket > last.t) {
        const o = last.c;
        this.candles.push({ t: bucket, o, h: Math.max(o, close), l: Math.min(o, close), c: close, v });
        this.candles.shift();
      } else {
        // 时钟向后跳时继续更新最后一根，避免把历史插成倒序。
        last.h = Math.max(last.h, close);
        last.l = Math.min(last.l, close);
        last.c = close;
        last.v += v;
      }
    }
  };

  /* ── 布局与渲染 ───────────────────────────────── */
  const COMPACT_MIN_W = 800, COMPACT_MIN_H = 520;
  let layout = null, scale = 1, dpr = 1;

  // Wallpaper Engine sends its Performance FPS through this callback; it doesn't
  // throttle our Canvas drawing. Sampling and bridge timers stay independent.
  let frameMs = 1000 / 30, nextDrawAt = null;
  const listener = window.wallpaperPropertyListener || (window.wallpaperPropertyListener = {});
  listener.applyGeneralProperties = function (properties) {
    const fps = properties && properties.fps;
    if (!Number.isSafeInteger(fps) || fps <= 0 || 1000 / fps === frameMs) return;
    frameMs = 1000 / fps;
    nextDrawAt = null;
  };

  function measureLayout(W, H) {
    const normalPad = PT.clamp(W * 0.012, 10, 26);
    const normalGap = PT.clamp(W * 0.007, 7, 16);
    const titleH = PT.clamp(H * 0.062, 44, 62);
    const normalStripH = PT.clamp(H * 0.115, 74, 108);
    const normalStripY = normalPad * 0.7 + titleH + normalGap;
    const normalBodyY = normalStripY + normalStripH + normalGap;
    const normalBodyH = H - normalBodyY - normalPad;
    const normalInstH = PT.clamp(normalBodyH * 0.19, 120, 176);
    const normalCoresH = PT.clamp(normalBodyH * 0.19, 110, 170);
    const normalTapeH = PT.clamp(normalBodyH * 0.155, 110, 168);
    const normalEconH = PT.clamp(normalBodyH * 0.135, 96, 150);
    const normalBookH = normalBodyH - normalInstH - normalCoresH - normalTapeH - normalEconH - normalGap * 4;
    const normalRightW = PT.clamp(W * 0.265, 300, 540);
    const normalLeftW = W - normalPad * 2 - normalRightW - normalGap;
    return { W, H, normalPad, normalGap, titleH, normalStripH,
      normalInstH, normalCoresH, normalTapeH, normalEconH, normalBookH, normalRightW, normalLeftW };
  }

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    const cssW = window.innerWidth || document.documentElement.clientWidth;
    const cssH = window.innerHeight || document.documentElement.clientHeight;
    if (layout && ratio === dpr && canvas.style.width === cssW + 'px' && canvas.style.height === cssH + 'px') return;
    dpr = ratio;
    // Resizing the backing buffer clears its pixels, even between frame deadlines.
    nextDrawAt = null;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    layout = null;
    scale = 1;
    if (!(cssW > 0 && cssH > 0)) return;

    layout = measureLayout(cssW, cssH);
    // A short preview can clip the fixed-height cards; a very narrow one
    // can run out of space even for the two 16px left-card side insets.
    if (layout.normalBookH < 90 || layout.normalLeftW <= 32) {
      scale = Math.min(1, cssW / COMPACT_MIN_W, cssH / COMPACT_MIN_H);
      if (scale < 1) {
        layout = measureLayout(Math.max(COMPACT_MIN_W, cssW / scale),
          Math.max(COMPACT_MIN_H, cssH / scale));
      }
    }
  }

  function drawBg(W, H) {
    const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
    g.addColorStop(0, '#070a10'); g.addColorStop(0.55, C.bg); g.addColorStop(1, '#05070b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 极淡径向光
    const rad = ctx.createRadialGradient(W * 0.5, -H * 0.1, 0, W * 0.5, -H * 0.1, H * 1.1);
    rad.addColorStop(0, 'rgba(77,141,255,0.05)');
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, W, H);
  }

  // On a narrow chart, keep both labels on the same row without hiding
  // the actual period or metric value. Canvas maxWidth only shrinks text
  // when the measured pair cannot fit at its natural size.
  function fitChartRow(left, right, y, leftText, leftFont, leftColor, rightText, rightFont, rightColor) {
    const available = right - left;
    if (available <= 0) return;
    ctx.save();
    ctx.font = leftFont; const aw = ctx.measureText(leftText).width;
    ctx.font = rightFont; const bw = ctx.measureText(rightText).width;
    const gap = Math.min(12, available * 0.1);
    const scale = Math.min(1, (available - gap) / (aw + bw || 1));
    ctx.textBaseline = 'middle';
    if (aw > 0) {
      ctx.font = leftFont; ctx.fillStyle = leftColor; ctx.textAlign = 'left';
      ctx.fillText(leftText, left, y, aw * scale);
    }
    if (bw > 0) {
      ctx.font = rightFont; ctx.fillStyle = rightColor; ctx.textAlign = 'right';
      ctx.fillText(rightText, right, y, bw * scale);
    }
    ctx.restore();
  }

  function render() {
    // 壁纸恢复绘制时，定时轮询可能尚未运行，不能先闪出旧读数。
    if (S.connected && !recent(lastTickAt)) clearTick();
    if (!layout) return;
    const { W, H, normalPad, normalGap, titleH, normalStripH, normalInstH,
      normalCoresH, normalTapeH, normalEconH, normalBookH, normalRightW } = layout;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    drawBg(W, H);

    // Reflow only when the ordinary column cannot leave a readable book card.
    const compact = W >= COMPACT_MIN_W && H >= COMPACT_MIN_H && normalBookH < 90;
    const pad = compact ? Math.min(normalPad, 12) : normalPad;
    const gap = compact ? 6 : normalGap;
    const innerW = W - pad * 2;
    const stripH = compact ? 70 : normalStripH;
    const titleY = pad * 0.7;
    const stripY = titleY + titleH + gap;
    const bodyY = stripY + stripH + gap;
    const bodyH = H - bodyY - (compact ? 18 : pad);

    PT.drawTitleBar(ctx, { x: pad, y: titleY, w: innerW, h: titleH }, S, compact);
    PT.drawIndexCards(ctx, { x: pad, y: stripY, w: innerW, h: stripH }, S, ['000001', '000002', '000003'], compact);

    // 分栏
    const rightW = compact ? PT.clamp(innerW * 0.38, 290, 540) : normalRightW;
    const leftW = innerW - rightW - gap;
    // Move the event feed under the left column rather than shrinking all text.
    const compactTapeH = PT.clamp(Math.round(bodyH * 0.18), 68, 102);
    const leftBodyH = bodyH - (compact ? compactTapeH + gap : 0);
    const chartH = Math.round((leftBodyH - gap) * 0.605);
    const procH = leftBodyH - chartH - gap;

    // 左：K线卡 + 进程表
    PT.card(ctx, pad, bodyY, leftW, chartH);
    const t = PT.tickOf(S);
    const selm = (t && t.selected) || {};
    const chartPeriod = S.connected ? S.period : Demo.tick.periodMs;
    const chartTitle = (selm.name || '行情') + '  ·  K 线';
    const periodLabel = (chartPeriod / 1000) + 's';
    // 标题右侧行情摘要
    const dec = selm.decimals === undefined ? 2 : selm.decimals;
    const chg = selm.chg || 0;
    const col = PT.changeColor(chg, t && t.redUp);
    const value = PT.fmt(selm.value, dec), change = selm.chgText || '';
    const left = pad + 16, right = pad + leftW - 16, headerY = bodyY + 22;
    const valueFont = '600 15px ' + F.num, changeFont = '600 12px ' + F.num;
    let chartTop = 34;
    if (compact) {
      PT.cardTitle(ctx, left, headerY, leftW - 32, chartTitle, periodLabel);
      PT.text(ctx, value, left, bodyY + 40, valueFont, C.textHi);
      PT.text(ctx, change, right, bodyY + 40, changeFont, col, 'right');
      chartTop = 50;
    } else {
      // The period and change used to share the same right-aligned anchor.
      // Reserve separate, measured space for the period, value, and change.
      const titleFont = '600 13px ' + F.ui, periodFont = '12px ' + F.mono;
      ctx.save();
      ctx.font = changeFont; const changeW = ctx.measureText(change).width;
      ctx.font = valueFont; const valueW = ctx.measureText(value).width;
      ctx.font = periodFont; const periodW = ctx.measureText(periodLabel).width;
      ctx.font = titleFont; const titleW = ctx.measureText(chartTitle).width;
      ctx.restore();
      const valueRight = right - changeW - 12;
      const periodRight = valueRight - valueW - 12;
      if (periodRight - periodW >= left + titleW + 12) {
        PT.cardTitle(ctx, left, headerY, periodRight - left, chartTitle, periodLabel);
        PT.text(ctx, value, valueRight, headerY, valueFont, C.textHi, 'right');
        PT.text(ctx, change, right, headerY, changeFont, col, 'right');
      } else {
        fitChartRow(left, right, headerY, chartTitle, titleFont, C.gold,
          periodLabel, periodFont, C.dim);
        fitChartRow(left, right, bodyY + 40, value, valueFont, C.textHi,
          change, changeFont, col);
        chartTop = 50;
      }
    }

    let candles = S.connected ? S.hist : Demo.candles;
    // 只有实际历史 K 线携带开收方向；保留 spark 占位图的原配色。
    const redUp = S.connected && S.hist && S.hist.length ? t.redUp : undefined;
    if (S.connected && (!candles || !candles.length)) {
      // 用 tick 里的 spark 兜底成走势
      const sp = selm.spark || [];
      candles = sp.map((v, i) => ({ t: i, o: v, h: v, l: v, c: v, v: 0 }));
    }
    PT.drawCandles(ctx, { x: pad, y: bodyY + chartTop, w: leftW, h: chartH - chartTop - 8 }, candles, { decimals: dec, redUp });

    PT.drawProcTable(ctx, { x: pad, y: bodyY + chartH + gap, w: leftW, h: procH }, S);
    if (compact) PT.drawTape(ctx, { x: pad, y: bodyY + chartH + procH + gap * 2, w: leftW, h: compactTapeH }, S);

    // 右列
    const rx = pad + leftW + gap;
    const instH = compact ? 86 : normalInstH;
    const coresH = compact ? 94 : normalCoresH;
    const tapeH = compact ? 0 : normalTapeH;
    const econH = compact ? 92 : normalEconH;
    const bookH = bodyH - instH - coresH - tapeH - econH - gap * (compact ? 3 : 4);
    const visibleBookH = compact ? bookH : Math.max(90, bookH);
    let y = bodyY;
    PT.drawInstrument(ctx, { x: rx, y: y, w: rightW, h: instH }, S, compact); y += instH + gap;
    PT.drawCores(ctx, { x: rx, y: y, w: rightW, h: coresH }, S, compact); y += coresH + gap;
    PT.drawBook(ctx, { x: rx, y: y, w: rightW, h: visibleBookH }, S); y += visibleBookH + gap;
    if (!compact) {
      PT.drawTape(ctx, { x: rx, y: y, w: rightW, h: tapeH }, S); y += tapeH + gap;
    }
    PT.drawEconomy(ctx, { x: rx, y: y, w: rightW, h: econH }, S);

    // 离线水印
    if (!S.connected) {
      ctx.save();
      ctx.font = '11px ' + F.ui; ctx.fillStyle = 'rgba(255,169,64,0.55)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText('离线演示数据 · 启动 PerfTicker 数据桥后自动接入实时行情', W / 2, H - 6);
      ctx.restore();
    }
  }

  function loop(now) {
    requestAnimationFrame(loop);
    if (!layout || (nextDrawAt !== null && now < nextDrawAt)) return;
    // Keep the cadence when refresh rate isn't a multiple of FPS. After a stall
    // start a fresh period instead of replaying overdue frames.
    nextDrawAt = nextDrawAt === null || now - nextDrawAt >= 2 * frameMs
      ? now + frameMs : Math.max(now, nextDrawAt + frameMs);
    S.clock = Date.now();
    render();
  }

  /* ── 启动 ─────────────────────────────────────── */
  function boot() {
    document.documentElement.setAttribute('data-ws', '0');
    resize();
    window.addEventListener('resize', () => { resize(); });
    Demo.init();
    // 首次连接（失败则保持演示）
    discover().then(() => {
      if (S.base) pollTick();
    });
    // 定时抓取实时数据；未连接则推进演示数据
    setInterval(() => {
      if (S.connected && !recent(lastTickAt)) clearTick();
      if (S.base) pollTick();
      if (!S.connected) {
        Demo.step();
        S.demo = Demo.tick;
        // 每 10 秒再尝试重连
        if (!S.base && (Date.now() / 1000 | 0) % 10 === 0) discover();
      }
    }, 1000);
    nextDrawAt = performance.now() + frameMs;
    render();               // 立即绘制首帧，保证 headless / 隐藏页也有画面
    requestAnimationFrame(loop);
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') boot();
  else window.addEventListener('DOMContentLoaded', boot);
})();
