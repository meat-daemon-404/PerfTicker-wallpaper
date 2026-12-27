#!/usr/bin/env node
/** Check the Wallpaper Engine entry point and render a frame without a live bridge. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const project = JSON.parse(read('wallpaper/project.json'));
assert.equal(project.file, 'index.html');
assert.ok(project.general?.properties);
const html = read('wallpaper/' + project.file);
assert.match(html, /<canvas\b[^>]*\bid=["']stage["']/);
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)].map(m => m[1]);
assert.deepEqual(scripts, ['js/theme.js', 'js/chart.js', 'js/panels.js', 'js/procs.js', 'js/app.js']);

// Exercise the actual render path, not just the names of helpers in theme.js.
const labels = new Set();
let depth = 0;
const gradient = () => ({ addColorStop() {} });
const ctx = {
  save() { depth++; },
  restore() { assert.ok(depth > 0, 'Unbalanced Canvas restore'); depth--; },
  createLinearGradient: gradient, createRadialGradient: gradient,
  fillText(text) { labels.add(text); },
  measureText(text) { return { width: String(text).length * 8 }; },
  beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, arcTo() {},
  fill() {}, fillRect() {}, stroke() {}, clip() {}, setLineDash() {}, setTransform() {},
};
const canvas = { style: {}, getContext: kind => kind === '2d' ? ctx : null };
const window = { innerWidth: 1920, innerHeight: 1080, addEventListener() {} };
let advance, frame, frameTime = 0;
const context = vm.createContext({
  window,
  document: {
    readyState: 'complete', documentElement: { setAttribute() {} },
    getElementById: id => id === 'stage' ? canvas : null,
  },
  // No real timers, HTTP requests, or WebSockets in this offline smoke test.
  fetch: async () => ({ ok: false }), AbortController, setTimeout() {}, clearTimeout() {},
  setInterval(fn) { advance = fn; },
  performance: { now: () => 0 },
  requestAnimationFrame(fn) { frame = () => fn(frameTime += 100); },
});
function boot(sandbox) {
  for (const src of scripts) {
    vm.runInContext(read('wallpaper/' + src), sandbox, { filename: src, timeout: 2000 });
  }
}
boot(context);
const { PT } = window;
assert.equal(PT.theme.fmt, PT.fmt);
assert.equal(PT.fmt(2.5), '2.50');
assert.equal(PT.fmtSigned(-2.5, 1), '-2.5');
assert.equal(PT.fmt.pct(10), '10%');
assert.equal(PT.fmt.temp(null), '--°C');
assert.ok(labels.has('PerfTicker') && labels.has('离线演示'));
assert.equal(depth, 0);
labels.clear();
advance();
frame();
assert.ok(labels.has('MA20') && labels.has('CPU 负载') && labels.has('营收中心'));
PT.drawCores(ctx, { x: 0, y: 0, w: 400, h: 150 }, { connected: true, tick: {} });
assert.equal(depth, 0, 'Unbalanced Canvas save');

// Replay display callbacks against the real wallpaper scripts. Count full paints,
// not rAFs: bridge polls and the sample clock must stay outside the render limit.
{
  function display() {
    let draws = 0, frame, resize, timerMs;
    const win = { innerWidth: 320, innerHeight: 180, devicePixelRatio: 1,
      wallpaperPropertyListener: { applyUserProperties() { return 'preserved'; } },
      addEventListener(event, callback) { if (event === 'resize') resize = callback; } };
    const surface = { style: {}, getContext: () => ({ ...ctx, setTransform() { draws++; } }) };
    boot(vm.createContext({ ...context, window: win,
      document: { ...context.document, getElementById: () => surface,
        documentElement: { ...context.document.documentElement, clientWidth: 0, clientHeight: 0 } },
      requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; },
      setInterval(_fn, ms) { timerMs = ms; },
    }));
    assert.equal(draws, 1, 'Boot paints immediately, before the host settings and first rAF');
    assert.equal(timerMs, 1000, 'Host FPS must not change the data sampling clock');
    assert.equal(win.wallpaperPropertyListener.applyUserProperties(), 'preserved');
    return {
      step(stamp) { const run = frame; frame = undefined; run(stamp); return draws; },
      set(props) { win.wallpaperPropertyListener.applyGeneralProperties(props); },
      size(w, h, ratio) { Object.assign(win, { innerWidth: w, innerHeight: h, devicePixelRatio: ratio }); resize(); },
      surface,
    };
  }
  for (const [hz, fps] of [[144, null], [144, 10], [144, 30], [144, 60], [144, 144], [60, 120]]) {
    const view = display();
    if (fps) view.set({ fps });
    let paints;
    for (let i = 1; i <= 3 * hz; i++) paints = view.step(Math.round(i * 10000 / hz) / 10) - 1;
    const expected = 3 * Math.min(hz, fps || 30);
    assert.ok(Math.abs(paints - expected) <= 1, `${hz} Hz / ${fps || 'default'} FPS: ${paints} paints`);
  }
  const view = display();
  view.set({ fps: 10 });
  const counts = times => times.map(t => view.step(t));
  assert.deepEqual(counts([3, 38, 96, 106, 160, 201, 205]), [2, 2, 2, 3, 3, 3, 4]);
  assert.deepEqual(counts([18002, 18009, 18017, 18104]), [5, 5, 5, 6], 'No backlog after resume');
  view.set({ fps: 60 });
  assert.equal(view.step(18110), 7);
  for (const properties of [null, {}, { fps: 60 }, { fps: 0 }, { fps: -1 }, { fps: NaN }]) view.set(properties);
  assert.deepEqual(counts([18117, 18128]), [7, 8], 'Unchanged or invalid settings retain the deadline');
  view.size(320, 180, 1);
  assert.equal(view.step(18129), 8, 'A no-op resize must not bypass the FPS limit');
  view.size(320, 180, 2);
  assert.equal(view.surface.width, 640);
  assert.equal(view.step(18130), 9, 'A backing resize must paint at the next rAF');
  view.size(0, 0, 2);
  assert.equal(view.step(18131), 9, 'Do not paint zero-sized buffers');
  view.size(320, 180, 2);
  assert.equal(view.step(18132), 10, 'Recover immediately from a zero-sized viewport');
}

// The wallpaper follows color changes in valid ticks even when sampling is paused.
{
  const paints = [], bodies = [];
  const canvas = { style: {}, getContext: () => ({
    ...ctx, fillText(s) { paints.push([s, this.fillStyle]); },
    fillRect() { if (this.fillStyle === PT.C.up || this.fillStyle === PT.C.down) bodies.push(this.fillStyle); },
  }) };
  const selected = { code: '000002', value: 2, chg: 1, chgText: 'fixture gain' };
  const metrics = [selected, { code: '000001', value: 2, chg: -1, chgText: 'fixture loss' }];
  const hello = { app: 'PerfTicker', selected: '000002', periodMs: 5000 };
  const candles = [3, 2, 1].map(c => ({ o: 2, h: 3, l: 1, c, v: 1 }));
  const reply = data => ({ ok: true, json: async () => data });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const live = { ...window, PT: undefined };
  let socket, historyCalls = 0;
  boot(vm.createContext({
    ...context, window: live,
    document: { ...context.document, getElementById: () => canvas },
    WebSocket: class { constructor() { socket = this; } },
    fetch: async url => {
      const { pathname } = new URL(url);
      if (pathname === '/api/hello') return reply(hello);
      if (pathname === '/api/tick') return reply(null);
      assert.equal(pathname, '/api/history'); historyCalls++;
      return reply({ code: '000002', period: 5000, candles });
    },
  }));
  await flush();
  for (const redUp of [true, false, true, undefined, 'false']) {
    socket.onmessage({ data: JSON.stringify({ t: 1, redUp, selected, metrics,
      tape: [{ text: 'fixture status', color: 'down' }] }) });
    await flush();
    paints.length = bodies.length = 0;
    frame();
    const up = redUp === false ? PT.C.down : PT.C.up;
    const down = redUp === false ? PT.C.up : PT.C.down;
    const colors = s => paints.filter(([label]) => label === s).map(([,color]) => color);
    assert.deepEqual(colors('fixture gain'), [up, up, up], 'Positive metric must follow redUp');
    assert.deepEqual(colors('fixture loss'), [down], 'Negative metric must follow redUp');
    assert.deepEqual(bodies, [up, up, down], 'Candle bodies must follow redUp');
    assert.deepEqual(colors('LIVE'), [PT.C.down], 'LIVE stays green');
    assert.deepEqual(colors('fixture status'), [PT.C.down], 'Tape stays unchanged');
  }
  assert.equal(historyCalls, 1, 'Palette changes should not reload candle history');
  assert.equal(depth, 0);
}

// Use font-sensitive metrics: the renderer must measure the number before
// switching to the smaller unit font or restoring the caller's font.
const lines = [];
const fonts = [];
const layout = {
  ...ctx, font: '10px sans-serif',
  save() { fonts.push(this.font); },
  restore() { this.font = fonts.pop(); },
  measureText(text) { return { width: String(text).length * Number(this.font.match(/(\d+)px/)[1]) }; },
  fillText(text, x, y) { lines.push({ text, x, y, width: this.measureText(text).width }); },
};
const metric = { code: 'test', value: 3.25, unit: 'GHz' };
const book = Array.from({ length: 24 }, (_, i) => ({ name: 'fixture-' + i, cpu: 24 - i, mem: 64 }));
const state = { demo: { metrics: [metric], selected: metric, book } };
const rect = { x: 0, y: 0, w: 400, h: 110 };
for (const draw of [PT.drawIndexCards, PT.drawInstrument]) {
  lines.length = 0;
  draw(layout, rect, state, [metric.code]);
  const value = lines.find(line => line.text === '3.25');
  const unit = lines.find(line => line.text === 'GHz');
  assert.ok(unit.x >= value.x + value.width + 4, 'Unit overlaps the value');
}
for (const [draw, height, spacing] of [[PT.drawBook, 110, 26], [PT.drawProcTable, 218, 16]]) {
  lines.length = 0;
  draw(layout, { ...rect, h: height }, state);
  const names = lines.filter(line => line.text.startsWith('fixture-'));
  assert.ok(names.length >= 2);
  for (let i = 1; i < names.length; i++) {
    assert.ok(names[i].y - names[i - 1].y >= spacing, 'Process rows overlap');
  }
  assert.ok(names.at(-1).y < height, 'Last row below card');
}
assert.equal(fonts.length, 0);

// Keep process labels clear of PID values, including wide Unicode names.
for (const w of [190, 300, 440, 650]) {
  for (const name of ['a'.repeat(96), '壁纸'.repeat(60), '😀'.repeat(56), 'ok']) {
    lines.length = 0;
    PT.drawProcTable(layout, { x: 0, y: 0, w, h: 110 },
      { demo: { book: [{ name, pid: 987654, cpu: 9, mem: 12 }] } });
    const pid = lines.find(item => item.text === '987654');
    assert.ok(pid);
    const entry = lines.find(item => item.y === pid.y && item.x === 16);
    assert.ok(entry);
    assert.ok(entry.x + entry.width <= 16 + (w - 32) * 0.34 - 6 + 1e-9, 'Process name overlaps PID column');
    if (name === 'ok') assert.equal(entry.text, name);
    else assert.ok(entry.text.endsWith('…'));
    assert.equal(entry.text, entry.text.toWellFormed());
  }
}

// The clock and status pill must be independent. A narrow portrait can
// reflow the title without clipping a long CPU/GPU name or changing the
// ordinary compact header.
for (const [w, h, compact] of [
  [1900, 62, false], [780, 62, false], [620, 62, false],
  [380, 62, false], [340, 46, false], [780, 44, true],
]) {
  for (const connected of [false, true]) {
    const titleLines = [], fonts = [];
    const titleCtx = {
      ...ctx, font: '12px sans-serif', textAlign: 'left',
      save() { fonts.push({ font: this.font, textAlign: this.textAlign }); },
      restore() { assert.ok(fonts.length); Object.assign(this, fonts.pop()); },
      measureText(text) {
        return { width: String(text).length * Number(this.font.match(/(\d+(?:\.\d+)?)px/)[1]) * 0.6 };
      },
      fillText(text, x, y, maxWidth) {
        const fontSize = Number(this.font.match(/(\d+(?:\.\d+)?)px/)[1]);
        const natural = this.measureText(text).width;
        const width = Math.min(natural, maxWidth === undefined ? Infinity : maxWidth);
        const left = this.textAlign === 'right' ? x - width : this.textAlign === 'center' ? x - width / 2 : x;
        titleLines.push({ text, left, right: left + width, x, y, fontSize, ratio: width / natural });
      },
    };
    const cpu = compact ? 'Fixture CPU' : 'AMD Ryzen Threadripper PRO 7995WX 96-Core Processor';
    const gpu = 'Fixture GPU';
    const state = { connected, clock: 1798329600000,
      hello: { cpu, gpu }, tick: { cpuName: cpu, gpu: { name: gpu } },
      demo: { cpuName: 'Demo CPU', gpu: { name: 'Demo GPU' } } };
    PT.drawTitleBar(titleCtx, { x: 10, y: 5, w, h }, state, compact);
    assert.equal(titleLines.length, 8);
    assert.deepEqual(titleLines.slice(3, 5).map(x => x.text),
      connected ? [cpu, gpu] : ['Demo CPU', 'Demo GPU']);
    const status = titleLines[7], clock = titleLines[5];
    assert.equal(status.text, connected ? 'LIVE' : '离线演示');
    const pillLeft = status.x - 22, pillRight = pillLeft + 74;
    assert.ok(pillRight <= clock.left - 8 + 1e-8, 'Status overlaps clock');
    if (titleLines[3].y < status.y) {
      // Standard two-line title: the groups need horizontal separation.
      assert.ok(Math.max(titleLines[3].right, titleLines[4].right) <= pillLeft - 12 + 1e-8);
      assert.ok(Math.max(...titleLines.slice(0, 3).map(x => x.right)) <=
        Math.min(titleLines[3].left, titleLines[4].left) - 12 + 1e-8);
    } else {
      // Portrait reflow: both complete hardware labels are in separate lower rows.
      assert.ok(titleLines[3].y > titleLines[2].y && titleLines[4].y > titleLines[3].y);
    }
    for (const line of titleLines) {
      assert.ok(line.left >= 10 && line.right <= 10 + w + 1e-8);
      assert.ok(line.y >= 5 && line.y <= 5 + h);
      assert.ok(line.fontSize >= 10 && line.ratio >= 0.8, 'Unreasonably compressed title label');
    }
    if (compact || w === 1900) assert.ok(titleLines[3].y < status.y);
    assert.equal(fonts.length, 0);
  }
}

// An OPEN socket can stop delivering ticks. Repeat the same valid sample
// (e.g. paused acquisition), then freeze the bridge but keep rendering.
{
  let now = 1700000000000, reconnect;
  const sockets = [], polls = [];
  class Clock extends Date { static now() { return now; } }
  const reply = data => ({ ok: true, json: async () => data });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const hello = { app: 'PerfTicker', cpu: 'Fixture CPU', gpu: 'Fixture GPU' };
  const sample = name => ({ t: 0, intervalMs: 20000, selected: { code: '000002', name, value: 0 } });
  boot(vm.createContext({
    ...context, window: { ...window, PT: undefined }, Date: Clock,
    setTimeout(fn, ms) { if (ms === 3000) reconnect = fn; },
    WebSocket: class {
      constructor() { this.readyState = 0; sockets.push(this); }
      open() { this.readyState = 1; this.onopen(); }
      sendFrame(data) { this.onmessage({ data: JSON.stringify(data) }); }
      close() { this.readyState = 3; this.onclose(); }
    },
    fetch: async url => {
      const { pathname } = new URL(url);
      if (pathname === '/api/tick') return new Promise(resolve => polls.push(tick => resolve(reply(tick))));
      if (pathname === '/api/hello') return reply(hello);
      return reply({});
    },
  }));
  await flush();
  const draw = () => { labels.clear(); frame(); };
  const assertDemoNames = () => {
    assert.ok(labels.has('Demo CPU') && labels.has('Demo GPU'), 'Demo header must use demo device names');
    assert.ok(!labels.has('Fixture CPU') && !labels.has('Fixture GPU'));
  };
  draw();
  assertDemoNames(); // A discovered HTTP bridge hasn't delivered a snapshot.
  const first = sockets[0];
  first.open();
  first.sendFrame(hello);
  draw();
  assertDemoNames(); // An open socket and hello still aren't a live snapshot.
  for (let i = 0; i < 21; i++) {
    first.sendFrame(sample('slow sampler'));
    now += 1000;
    advance();
  }
  first.sendFrame(hello);
  first.sendFrame({});
  now += 3999;
  advance();
  draw();
  assert.ok(labels.has('LIVE') && labels.has('slow sampler'));
  assert.ok(labels.has('Fixture CPU') && labels.has('Fixture GPU'));
  assert.equal(polls.length, 1, 'A healthy push should suppress polling');
  now++;
  draw(); // Rendering can resume before background timers.
  assert.ok(!labels.has('LIVE') && !labels.has('slow sampler') && labels.has('离线演示'));
  assertDemoNames();
  advance();
  assert.equal(polls.length, 2, 'Silent socket still suppresses HTTP fallback');
  polls[1](sample('HTTP recovery'));
  await flush();
  draw();
  assert.ok(labels.has('LIVE') && labels.has('HTTP recovery'));
  assert.ok(labels.has('Fixture CPU') && labels.has('Fixture GPU'));
  now += 3000;
  reconnect();
  sockets[1].open();
  sockets[1].sendFrame({ t: null });
  advance(); // OPEN alone does not mean the new push channel is healthy.
  assert.equal(polls.length, 3);
  sockets[1].sendFrame(sample('fresh push'));
  first.sendFrame(sample('retired socket'));
  polls[2](sample('delayed HTTP'));
  await flush();
  draw();
  assert.ok(labels.has('fresh push') && !labels.has('retired socket') && !labels.has('delayed HTTP'));
  assert.equal(depth, 0);
}

// A successful JSON response from another local app is not a bridge.
{
  const helloPorts = [], tickPorts = [], sockets = [];
  const payloads = new Map([
    ['51789', { app: 'Other app', cpu: 'Wrong CPU' }],
    ['51790', null],
    ['51791', { app: 'PerfTicker', protocol: 1, cpu: 'Discovered CPU' }],
  ]);
  const reply = data => ({ ok: true, json: async () => data });
  boot(vm.createContext({
    ...context, window: { ...window, PT: undefined },
    WebSocket: class { constructor(url) { sockets.push(new URL(url).port); } },
    fetch: async url => {
      const { pathname, port } = new URL(url);
      if (pathname === '/api/hello') {
        helloPorts.push(port);
        return reply(payloads.get(port));
      }
      if (pathname === '/api/tick') {
        tickPorts.push(port);
        return reply({ t: 0, selected: { code: '000002', name: 'Discovered metric', value: 28 } });
      }
      assert.equal(pathname, '/api/history');
      return reply({ code: '000002', period: 5000, candles: [] });
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(helloPorts, ['51789', '51790', '51791'], 'Skip unrelated successful JSON');
  assert.deepEqual(sockets, ['51791']);
  assert.deepEqual(tickPorts, ['51791']);
  labels.clear();
  frame();
  assert.ok(labels.has('LIVE') && labels.has('Discovered CPU') && labels.has('Discovered metric'));
  assert.ok(!labels.has('Wrong CPU'));
  assert.equal(depth, 0);
}

// Slow discovery JSON uses the same deadline as its response headers.
{
  let now = 0, serial = 0, slowSignal;
  const timers = new Map(), probes = [], sockets = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const defer = (fn, ms) => {
    const id = ++serial;
    timers.set(id, { at: now + ms, fn });
    return id;
  };
  const advanceTo = async ms => {
    now = ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) { timers.delete(id); t.fn(); }
    }
    await flush();
  };
  class Clock extends Date { static now() { return 1700000000000 + now; } }
  const reply = data => ({ ok: true, json: async () => data });
  const hello = { app: 'PerfTicker', selected: '000002', periodMs: 5000 };
  boot(vm.createContext({
    ...context, window: { ...window, PT: undefined }, Date: Clock,
    setTimeout: defer, clearTimeout: id => timers.delete(id),
    WebSocket: class { constructor(url) { sockets.push(new URL(url).port); } },
    fetch: async (url, { signal }) => {
      const { pathname, port } = new URL(url);
      if (pathname === '/api/tick') return reply({ t: 0, selected: { code: '000002', name: 'startup recovery' } });
      if (pathname !== '/api/hello') return { ok: false };
      probes.push(port);
      if (port !== '51789') return reply(hello);
      return { ok: true, json: () => new Promise((resolve, reject) => {
        slowSignal = signal;
        const id = defer(() => resolve(hello), 700);
        signal.addEventListener('abort', () => {
          timers.delete(id);
          reject(signal.reason);
        }, { once: true });
      }) };
    },
  }));
  await flush();
  assert.ok(slowSignal, 'the first response body was requested');
  await advanceTo(449);
  assert.deepEqual(probes, ['51789'], 'do not abort discovery early');
  await advanceTo(450);
  assert.equal(slowSignal.aborted, true, 'discovery deadline covers the response body');
  assert.deepEqual(probes, ['51789', '51790']);
  assert.deepEqual(sockets, ['51790']);
  labels.clear();
  frame();
  assert.ok(labels.has('LIVE') && labels.has('startup recovery'));
  assert.equal(depth, 0);
}

// A native selection change is sent in ticks, not a new hello. Deliver a
// delayed HTTP snapshot and A-B-A chart responses out of order.
const pending = [];
const response = data => ({ ok: true, json: async () => data });
const settle = () => new Promise(resolve => setImmediate(resolve));
const live = { ...window, PT: undefined };
let socket, finishPoll, closes;
boot(vm.createContext({
  ...context, window: live,
  WebSocket: class { constructor() { socket = this; } },
  fetch: async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/hello') return response({ app: 'PerfTicker', selected: '000002', periodMs: 5000 });
    if (pathname === '/api/tick') return new Promise(resolve => { finishPoll = resolve; });
    const code = searchParams.get('code'), period = Number(searchParams.get('period'));
    return new Promise(resolve => pending.push({ code, period, reply: c =>
      resolve(response({ code, period, candles: [{ c }] })) }));
  }
}));
await settle();
live.PT.drawCandles = (ctx, rect, candles) => { closes = Array.from(candles, bar => bar.c); };
const tick = (code, periodMs) => ({ t: 1, selected: { code }, periodMs });
const send = (...args) => socket.onmessage({ data: JSON.stringify(tick(...args)) });
send('000002', 5000);
pending[0].reply(65);
await settle();
frame();
assert.deepEqual(closes, [65]);
send('000001', 5000);
frame();
assert.deepEqual(closes, [], 'Old CPU load shown as clock frequency');
send('000001', 10000);
send('000001', 5000);
finishPoll(response(tick('000002', 5000)));
await settle();
assert.deepEqual(pending.map(p => [p.code, p.period]), [
  ['000002', 5000], ['000001', 5000], ['000001', 10000], ['000001', 5000],
]);
pending[3].reply(3.55);
await settle();
pending[2].reply(3.40);
pending[1].reply(3.35);
await settle();
frame();
assert.deepEqual(closes, [3.55]);
assert.equal(depth, 0);

// A history request's 2 s budget includes both headers and the JSON body.
// If the wallpaper resumes before its timers, a late body is still stale.
{
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function runHistory(headers, body, resumeLate = false, established = false) {
    let now = 0, serial = 0, push, signal, finishBody, closes;
    const timers = new Map();
    const reply = data => ({ ok: true, json: async () => data });
    const sample = { t: 0, selected: { code: '000002', spark: [7, 8] }, periodMs: 5000 };
    const history = { code: '000002', period: 5000,
      candles: [93, 94].map((c, t) => ({ t, c, o: c, h: c + 1, l: c - 1, v: 1 })) };
    const previous = { ...history, candles: history.candles.map(bar => ({ ...bar, c: bar.c - 1 })) };
    const defer = (fn, ms) => {
      const id = ++serial;
      timers.set(id, { at: now + ms, fn });
      return id;
    };
    const advanceTo = async until => {
      while (true) {
        const next = [...timers].filter(([, timer]) => timer.at <= until)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next) break;
        const [id, timer] = next;
        timers.delete(id);
        now = timer.at;
        timer.fn();
        await flush();
      }
      now = until;
    };
    const pending = (ms, signal, deliver) => new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const id = defer(finish, ms);
      function abort() {
        timers.delete(id);
        reject(signal.reason);
      }
      function finish() {
        timers.delete(id);
        signal.removeEventListener('abort', abort);
        resolve(deliver());
      }
      signal.addEventListener('abort', abort, { once: true });
      if (resumeLate) finishBody = finish;
    });
    const live = { ...window, PT: undefined };
    let requests = 0;
    boot(vm.createContext({
      ...context, window: live,
      Date: class extends Date { static now() { return 1700000000000 + now; } },
      setTimeout: defer, clearTimeout: id => timers.delete(id),
      WebSocket: class {
        constructor() {
          push = () => this.onmessage({ data: JSON.stringify(sample) });
        }
      },
      fetch: async (url, options) => {
        const { pathname } = new URL(url);
        if (pathname === '/api/hello') return reply({ app: 'PerfTicker', selected: '000002', periodMs: 5000 });
        if (pathname === '/api/tick') return reply(sample);
        assert.equal(pathname, '/api/history');
        requests++;
        if (established && requests === 1) return reply(previous);
        if (requests > (established ? 2 : 1)) return reply(history);
        signal = options.signal;
        return pending(headers, signal, () => ({
          ok: true, json: () => pending(body, signal, () => history)
        }));
      }
    }));
    const drawCandles = live.PT.drawCandles;
    live.PT.drawCandles = (ctx, rect, candles, opts) => {
      closes = Array.from(candles, bar => bar.c);
      drawCandles(ctx, rect, candles, opts);
    };
    const draw = () => { frame(); assert.equal(depth, 0); return closes; };
    await flush();
    assert.equal(requests, 1);
    if (established) {
      assert.deepEqual(draw(), [92, 93]);
      now = 4100;
      push();
      await flush();
      assert.equal(requests, 2);
      assert.deepEqual(draw(), [92, 93], 'Keep existing history during its refresh');
    } else {
      assert.deepEqual(draw(), [7, 8], 'Live spark fallback while history is pending');
    }
    const started = now;

    if (resumeLate) {
      await advanceTo(started + headers);
      now = started + headers + body;
      finishBody(); // Response microtask arrives before delayed timer.
      await flush();
    } else {
      await advanceTo(started + Math.max(2000, headers + body));
    }
    const observed = { aborted: signal.aborted, candles: draw() };
    now = started + 4100;
    push();
    await flush();
    assert.equal(requests, established ? 3 : 2, 'History can refresh after a failed request');
    assert.deepEqual(draw(), [93, 94], 'A healthy refresh reaches the real renderer');
    return observed;
  }

  const observed = [
    await runHistory(15, 35),
    await runHistory(800, 1199),
    await runHistory(25, 1975),
    await runHistory(25, 2500),
    await runHistory(1000, 1350),
    await runHistory(2100, 10),
    await runHistory(25, 2475, true),
    await runHistory(25, 2500, false, true)
  ];
  assert.deepEqual(observed, [
    { aborted: false, candles: [93, 94] },
    { aborted: false, candles: [93, 94] },
    { aborted: true, candles: [7, 8] },
    { aborted: true, candles: [7, 8] },
    { aborted: true, candles: [7, 8] },
    { aborted: true, candles: [7, 8] },
    { aborted: false, candles: [7, 8] },
    { aborted: true, candles: [92, 93] }
  ]);
}

// Demo candles belong to the sampling clock, not the wallpaper frame clock.
{
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function demoFixture(bridge = false) {
    let now = 1700000000000, seed = 612, bars, selected, chart, randomCalls = 0;
    const sample = { t: 1, periodMs: 10000, selected: { code: '000001', name: 'Live metric', value: 12 } };
    let tick = bridge ? sample : null;
    const history = { code: '000001', period: 10000,
      candles: [11, 12].map((c, t) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 1 })) };
    const math = Object.create(Math);
    math.random = () => {
      randomCalls++;
      return (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
    };
    const reply = body => ({ ok: true, json: async () => body });
    const live = { ...window, PT: undefined };
    boot(vm.createContext({
      ...context, window: live, Math: math,
      Date: class extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      },
      WebSocket: class {},
      fetch: async url => {
        if (!bridge) return { ok: false };
        const path = new URL(url).pathname;
        if (path === '/api/hello') return reply({ app: 'PerfTicker', selected: '000001', periodMs: 10000 });
        if (path === '/api/tick') return reply(tick);
        assert.equal(path, '/api/history');
        return reply(history);
      }
    }));
    const { drawCandles, drawInstrument, cardTitle } = live.PT;
    live.PT.drawCandles = (ctx, rect, candles, opts) => {
      bars = JSON.parse(JSON.stringify(candles));
      drawCandles(ctx, rect, candles, opts);
    };
    live.PT.drawInstrument = (ctx, rect, state) => {
      selected = live.PT.tickOf(state)?.selected?.value;
      drawInstrument(ctx, rect, state);
    };
    live.PT.cardTitle = (ctx, x, y, w, title, right) => {
      if (title.endsWith('K 线')) chart = [title, right];
      cardTitle(ctx, x, y, w, title, right);
    };
    await flush();
    const nextSample = advance, nextFrame = frame;
    return {
      draw() { nextFrame(); assert.equal(depth, 0); return { bars, selected, chart }; },
      shift(ms) { now += ms; },
      rng: () => randomCalls,
      setLive(ok) { tick = ok ? sample : null; },
      async update() { nextSample(); await flush(); },
    };
  }

  const runDemo = async repaintCount => {
    const screen = await demoFixture();
    const start = screen.draw();
    assert.equal(start.bars.length, 60);
    assert.deepEqual(start.chart, ['CPU 负载  ·  K 线', '5s']);
    assert.equal(start.bars.at(-1).c, start.selected);
    const state = [start];
    for (let n = 1; n <= 8; n++) {
      const before = screen.draw(), initialCalls = screen.rng();
      for (let i = 0; i < repaintCount; i++) {
        screen.shift(1000 / repaintCount);
        assert.deepEqual(screen.draw(), before, 'No chart sample arrived during paint');
      }
      assert.equal(screen.rng(), initialCalls, 'Painting must not advance demo randomness');
      await screen.update();
      const after = screen.draw();
      assert.equal(after.bars.length, 60);
      assert.equal(after.bars.at(-1).c, after.selected);
      if (n === 5) {
        assert.deepEqual(after.bars.slice(0, -1), before.bars.slice(1));
        assert.equal(after.bars.at(-1).t - before.bars.at(-1).t, 5000);
      } else {
        assert.deepEqual(after.bars.slice(0, -1), before.bars.slice(0, -1));
        assert.equal(after.bars.at(-1).t, before.bars.at(-1).t);
      }
      for (const { o, h, l, c, v } of after.bars) {
        assert.ok(l <= Math.min(o, c) && h >= Math.max(o, c) && v > 0);
      }
      state.push(after);
    }
    screen.shift(-20000);   // A corrected clock must not reorder the time series.
    await screen.update();
    const afterClock = screen.draw();
    assert.deepEqual(afterClock.bars.slice(0,-1), state.at(-1).bars.slice(0,-1));
    assert.equal(afterClock.bars.at(-1).t, state.at(-1).bars.at(-1).t);
    screen.shift(90000);    // A paused sampler adds one observation, not fictitious bars.
    await screen.update();
    const afterPause = screen.draw();
    assert.deepEqual(afterPause.bars.slice(0,-1), afterClock.bars.slice(1));
    assert.ok(afterPause.bars.at(-1).t > afterClock.bars.at(-1).t);
    return state;
  };
  assert.deepEqual(await runDemo(4), await runDemo(16), 'Refresh rate must not change sampled candles');

  const screen = await demoFixture(true);
  const live = screen.draw();
  assert.deepEqual(live.chart, ['Live metric  ·  K 线', '10s']);
  assert.deepEqual(live.bars.map(bar => bar.c), [11, 12]);

  screen.shift(6000);
  screen.setLive(false);
  const beforeSample = screen.draw();
  assert.deepEqual(beforeSample.chart, ['CPU 负载  ·  K 线', '5s']);
  assert.equal(beforeSample.bars.at(-1).c, beforeSample.selected);
  await screen.update();
  const offline = screen.draw();
  assert.deepEqual(offline.chart, ['CPU 综合指数  ·  K 线', '10s']);
  assert.equal(offline.bars.at(-1).c, offline.selected);
  assert.equal(offline.bars.at(-1).t - offline.bars.at(-2).t, 10000);

  screen.setLive(true);
  screen.shift(1000);
  await screen.update();
  assert.deepEqual(screen.draw(), live, 'No demo candles or labels can leak into a recovered live chart');
}

// The chart period, selected value and change are separate labels, even
// when the normal desktop header has to fall back to two rows.
for (const [w, h, live] of [
  [1920, 1080, false], [1366, 768, false], [800, 600, false],
  [1920, 1080, true], [650, 1080, true], [440, 1080, true], [800, 600, true],
]) {
  const labels = [], stack = [];
  let paint;
  const surface = {
    ...ctx, font: '12px sans-serif', textAlign: 'left',
    save() { stack.push({ font: this.font, textAlign: this.textAlign }); },
    restore() { assert.ok(stack.length); Object.assign(this, stack.pop()); },
    measureText(text) {
      return { width: String(text).length * Number(this.font.match(/(\d+)px/)[1]) * 0.65 };
    },
    fillText(text, x, y, maxWidth) {
      const width = Math.min(this.measureText(text).width, maxWidth === undefined ? Infinity : maxWidth);
      labels.push({ text: String(text), y, left: this.textAlign === 'right' ? x - width :
        this.textAlign === 'center' ? x - width / 2 : x,
        right: this.textAlign === 'right' ? x :
          this.textAlign === 'center' ? x + width / 2 : x + width });
    },
    setTransform() { labels.length = 0; },
  };
  const win = { ...window, innerWidth: w, innerHeight: h, PT: undefined };
  const metric = { code: '000303', name: '句柄数', value: 12876543, decimals: 0, chgText: '+1234567' };
  const reply = data => ({ ok: true, json: async () => data });
  boot(vm.createContext({
    ...context, window: win,
    document: { ...context.document, getElementById: () => ({ style: {}, getContext: () => surface }) },
    fetch: async url => {
      if (!live) return { ok: false };
      const path = new URL(url).pathname;
      if (path === '/api/hello') return reply({ app: 'PerfTicker', selected: metric.code, periodMs: 60000 });
      if (path === '/api/tick') return reply({ t: 1, selected: metric, periodMs: 60000 });
      return reply({ code: metric.code, period: 60000, candles: [] });
    },
    WebSocket: class {},
    setInterval() {},
    requestAnimationFrame(fn) { paint = fn; },
  }));
  await new Promise(resolve => setImmediate(resolve));
  const start = labels.findIndex(x => x.text.endsWith('  ·  K 线'));
  assert.ok(start >= 0);
  paint(100);
  const i = labels.findIndex(x => x.text.endsWith('  ·  K 线'));
  const header = labels.slice(i, i + 4);
  assert.equal(header.length, 4);
  assert.equal(header[1].text, live ? '60s' : '5s');
  if (live) assert.deepEqual(header.slice(2).map(x => x.text), ['12876543', '+1234567']);
  for (let a = 0; a < header.length; a++) {
    for (let b = a + 1; b < header.length; b++) {
      const l = header[a], r = header[b];
      if (l.y === r.y) assert.ok(l.right <= r.left || r.right <= l.left,
        `Overlapping chart labels at ${w}x${h}: ${l.text}, ${r.text}`);
    }
  }
  assert.equal(stack.length, 0);
}

// A small CSS viewport is supported by Wallpaper Engine even at DPR 2.
// Check the actual render calls, not a separately reimplemented layout.
for (const [width, height, dpr] of [
  [800, 520, 2], [800, 600, 1], [959, 539, 2], [960, 540, 1],
  [960, 540, 2], [961, 541, 2], [1024, 576, 2], [1280, 720, 1],
]) {
  const small = { ...window, innerWidth: width, innerHeight: height, devicePixelRatio: dpr, PT: undefined };
  const bounds = new Map();
  boot(vm.createContext({ ...context, window: small }));
  for (const name of ['drawTitleBar', 'drawIndexCards', 'drawCandles', 'drawProcTable',
    'drawInstrument', 'drawCores', 'drawBook', 'drawTape', 'drawEconomy']) {
    const draw = small.PT[name];
    small.PT[name] = function (ctx, rect, ...args) {
      bounds.set(name, rect);
      return draw(ctx, rect, ...args);
    };
  }
  for (let i = 0; i < 10; i++) advance();
  labels.clear();
  frame();
  assert.equal(canvas.width, width * dpr);
  assert.equal(canvas.height, height * dpr);
  assert.equal(bounds.size, 9);
  for (const [name, r] of bounds) {
    assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 &&
      r.x + r.w <= width && r.y + r.h <= height - 18 + 1e-8, name + ' is clipped');
  }
  for (const text of ['PerfTicker', 'MA20', '进程监控', '处理器核心',
    '五档盘口 · 活跃进程', '逐笔成交 · 事件', '营收中心', '模拟能耗成本']) {
    assert.ok(labels.has(text), 'Missing panel text: ' + text);
  }
  const tape = bounds.get('drawTape'), table = bounds.get('drawProcTable');
  assert.equal(tape.x, table.x);
  assert.ok(tape.y >= table.y + table.h);
  assert.equal(depth, 0);
}

// A reduced preview can be below the compact breakpoint at high DPR.
// Keep the backing canvas at its actual pixel size and fit all draw calls.
{
  let paint, resize, transform, painted = false;
  const bounds = new Map();
  const surface = {
    ...ctx,
    arcTo(_x1, _y1, _x2, _y2, radius) {
      assert.ok(radius >= 0, 'Negative rounded-card radius');
    },
    setTransform(a, b, c, d, e, f) { painted = true; transform = [a, b, c, d, e, f]; },
  };
  const preview = { style: {}, getContext: () => surface };
  const win = {
    innerWidth: 320, innerHeight: 180, devicePixelRatio: 2,
    addEventListener(event, callback) { if (event === 'resize') resize = callback; },
  };
  boot(vm.createContext({
    ...context, window: win,
    document: { ...context.document, documentElement: {
      ...context.document.documentElement, clientWidth: 0, clientHeight: 0,
    }, getElementById: () => preview },
    setInterval() {}, requestAnimationFrame(fn) { paint = () => fn(frameTime += 100); },
  }));
  for (const name of ['drawTitleBar', 'drawIndexCards', 'drawCandles', 'drawProcTable',
    'drawInstrument', 'drawCores', 'drawBook', 'drawTape', 'drawEconomy']) {
    const draw = win.PT[name];
    win.PT[name] = function (ctx, rect, ...args) {
      bounds.set(name, rect);
      return draw(ctx, rect, ...args);
    };
  }

  assert.equal(typeof paint, 'function', 'Tiny initial frame stopped the render loop');
  for (const [w, h, dpr, fitted] of [
    [320, 180, 2, true], [640, 360, 2, true], [799, 519, 1, true],
    [300, 810, 1, true], [0, 0, 1, false], [800, 520, 2, false],
    [960, 540, 2, false], [1920, 1080, 1, false], [760, 1000, 1, false],
  ]) {
    Object.assign(win, { innerWidth: w, innerHeight: h, devicePixelRatio: dpr });
    resize();
    bounds.clear();
    labels.clear();
    painted = false;
    paint();
    assert.equal(preview.width, w * dpr);
    assert.equal(preview.height, h * dpr);
    assert.equal(preview.style.width, w + 'px');
    assert.equal(preview.style.height, h + 'px');
    if (!w || !h) {
      assert.equal(painted, false, 'Do not draw an empty viewport');
      assert.equal(bounds.size, 0);
      continue;
    }
    assert.equal(bounds.size, 9);
    assert.ok(painted);
    const [a, b, c, d, e, f] = transform;
    assert.ok(a > 0 && a === d && b === 0 && c === 0 && e === 0 && f === 0);
    assert.ok(fitted ? a < dpr : a === dpr, 'Only unusable previews should be scaled');
    for (const [name, r] of bounds) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0
        && a * (r.x + r.w) <= preview.width + 1e-8
        && a * (r.y + r.h) <= preview.height + 1e-8, name + ' is outside the backing canvas');
    }
    for (const text of ['PerfTicker', 'MA20', '进程监控', '处理器核心',
      '五档盘口 · 活跃进程', '逐笔成交 · 事件', '营收中心', '离线演示']) {
      assert.ok(labels.has(text), 'Missing preview label: ' + text);
    }
    assert.equal(depth, 0);
  }
}

// At desktop size, a 12-column grid could give tall core counts negative
// load heights. Dense mode keeps every track and labels only when they fit.
for (const n of [128, 192, 256, 384]) {
  const card = { x: 11, y: 21, w: 470, h: 156 };
  const bars = [], texts = [];
  const canvas = {
    ...ctx,
    fillRect(...args) { bars.push(args); },
    fillText(text) { texts.push(text); },
    measureText(text) { return { width: String(text).length * 5.5 }; },
  };
  const loads = Array.from({ length: n }, (_, i) => i % 2 ? 100 : 0);
  PT.drawCores(canvas, card, { connected: true, tick: { coresPct: loads } }, false);
  assert.equal(bars.length, 2 * n);
  for (let i = 0; i < n; i++) {
    const [x, y, width, height] = bars[2 * i];
    assert.ok(width > 0 && height > 0 && x >= card.x && y >= card.y &&
      x + width <= card.x + card.w && y + height <= card.y + card.h);
    assert.equal(bars[2 * i + 1][3], loads[i] ? height : 0);
  }
  if (n === 128) {
    assert.ok(texts.includes('128 核') && texts.includes('128'));
  }
  if (n === 384) {
    assert.ok(texts.includes('384 核 · 编号隐藏') && !texts.includes('384'));
  }
  assert.equal(depth, 0);
}

// This is a source-level check, not a test of the running Windows service.
assert.match(read('PerfTicker/Bridge.cs'), /new TcpListener\(IPAddress\.Loopback,/);
console.log('[OK] Wallpaper assets, offline frames, formatters, and bridge source checked.');
