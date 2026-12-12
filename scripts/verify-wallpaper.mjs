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
for (const src of scripts) {
  vm.runInContext(read('wallpaper/' + src), context, { filename: src, timeout: 2000 });
}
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

// This is a source-level check, not a test of the running Windows service.
assert.match(read('PerfTicker/Bridge.cs'), /new TcpListener\(IPAddress\.Loopback,/);
console.log('[OK] Wallpaper assets, offline frames, formatters, and bridge source checked.');
