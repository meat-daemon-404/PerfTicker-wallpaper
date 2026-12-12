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

// This is a source-level check, not a test of the running Windows service.
assert.match(read('PerfTicker/Bridge.cs'), /new TcpListener\(IPAddress\.Loopback,/);
console.log('[OK] Wallpaper assets, offline frames, formatters, and bridge source checked.');
