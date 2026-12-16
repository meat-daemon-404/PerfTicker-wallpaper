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
let advance, frame;
const context = vm.createContext({
  window,
  document: {
    readyState: 'complete', documentElement: { setAttribute() {} },
    getElementById: id => id === 'stage' ? canvas : null,
  },
  // No real timers, HTTP requests, or WebSockets in this offline smoke test.
  fetch: async () => ({ ok: false }), AbortController, setTimeout() {}, clearTimeout() {},
  setInterval(fn) { advance = fn; },
  requestAnimationFrame(fn) { frame = fn; },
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

// An OPEN socket can stop delivering ticks. Repeat the same valid sample
// (e.g. paused acquisition), then freeze the bridge but keep rendering.
{
  let now = 1700000000000, reconnect;
  const sockets = [], polls = [];
  class Clock extends Date { static now() { return now; } }
  const reply = data => ({ ok: true, json: async () => data });
  const flush = () => new Promise(resolve => setImmediate(resolve));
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
      return reply({});
    },
  }));
  await flush();
  const draw = () => { labels.clear(); frame(); };
  const first = sockets[0];
  first.open();
  for (let i = 0; i < 21; i++) {
    first.sendFrame(sample('slow sampler'));
    now += 1000;
    advance();
  }
  first.sendFrame({ app: 'PerfTicker' });
  first.sendFrame({});
  now += 3999;
  advance();
  draw();
  assert.ok(labels.has('LIVE') && labels.has('slow sampler'));
  assert.equal(polls.length, 1, 'A healthy push should suppress polling');
  now++;
  draw(); // Rendering can resume before background timers.
  assert.ok(!labels.has('LIVE') && !labels.has('slow sampler') && labels.has('离线演示'));
  advance();
  assert.equal(polls.length, 2, 'Silent socket still suppresses HTTP fallback');
  polls[1](sample('HTTP recovery'));
  await flush();
  draw();
  assert.ok(labels.has('LIVE') && labels.has('HTTP recovery'));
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
  const hello = { selected: '000002', periodMs: 5000 };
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
    if (pathname === '/api/hello') return response({ selected: '000002', periodMs: 5000 });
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
        if (pathname === '/api/hello') return reply({ selected: '000002', periodMs: 5000 });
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

// This is a source-level check, not a test of the running Windows service.
assert.match(read('PerfTicker/Bridge.cs'), /new TcpListener\(IPAddress\.Loopback,/);
console.log('[OK] Wallpaper assets, offline frames, formatters, and bridge source checked.');
