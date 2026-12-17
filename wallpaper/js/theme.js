/* PerfTicker - Theme & Shared Utilities
 * Visual themes, layout modes, position presets, alert flash,
 * and shared formatting helpers (PT.fmt).
 * Exposed on window.PT.
 */
(function (root) {
  'use strict';

  var PT = root.PT = root.PT || {};

  var THEMES = ['cyber', 'minimal', 'retro', ' Eva', ' clean'].map(function (s) { return s.trim().toLowerCase(); });
  // Canonical list:
  THEMES = ['cyber', 'minimal', 'retro', 'eva', 'clean'];

  var LAYOUTS = ['full', 'compact', 'mini'];
  var POSITIONS = ['tl', 'tr', 'bl', 'br', 'center'];

  var state = {
    theme: 'cyber',
    layout: 'full',
    position: 'tr',
    scale: 1.0,
    opacity: 0.92,
    blur: true,
    showSparkline: true,
    showProcesses: true,
    showDisk: true,
    showTemps: true,
    fpsTarget: 30,
    alertCpuTemp: 85,
    alertGpuTemp: 85,
    alertCpuLoad: 95,
    alertRamLoad: 92,
    accentColor: null // null = theme default
  };

  /* -------------------- Canvas drawing helpers -------------------- */
  PT.C = {
    bgDeep: '#06080c', bg: '#0a0d13', panel: '#0e121a', panelHi: '#121721',
    panelSoft: '#151b26', rowHover: '#181f2c', rowSel: '#1c2433',
    line: '#181f2b', line2: '#232c3b', grid: '#141a25',
    chartBg: '#070a0f', chartBg2: '#0a0d14',
    textHi: '#e9eff8', txt: '#adb9cb', txtHi2: '#c2ccda',
    dim: '#748193', fade: '#465060', flat: '#9aa6b8',
    up: '#ff4d4f', down: '#00c08b',
    gold: '#f2c14e', goldDim: '#a88636', goldSoft: '#ffd98a',
    blue: '#4d8dff', purple: '#a074ff', cyan: '#3ad6d6', warn: '#ffa940'
  };

  PT.font = {
    num: '"Bahnschrift SemiCondensed","Bahnschrift","Cascadia Mono",Consolas,sans-serif',
    ui: '"Microsoft YaHei UI","Microsoft YaHei",-apple-system,"Segoe UI",sans-serif',
    mono: '"Cascadia Mono",Consolas,"Courier New",monospace'
  };

  // Directional marks follow the bridge palette; status and alarm colors do not.
  PT.changeColor = function (delta, redUp) {
    if (delta > 0.0001) return redUp === false ? PT.C.down : PT.C.up;
    if (delta < -0.0001) return redUp === false ? PT.C.up : PT.C.down;
    return PT.C.flat;
  };

  PT.tapeColor = function (name) {
    switch (name) {
      case 'up': return PT.C.up; case 'down': return PT.C.down;
      case 'warn': return PT.C.warn; case 'gold': return PT.C.gold;
      case 'blue': return PT.C.blue; case 'cyan': return PT.C.cyan;
      case 'fade': return PT.C.fade; case 'dim': return PT.C.dim;
      default: return PT.C.txt;
    }
  };

  PT.clamp = function (v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; };

  /* 圆角矩形路径（兼容旧 Chromium，不依赖 ctx.roundRect） */
  PT.rr = function (ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  /* 面板卡片：底色 + 细边 + 顶部高光 */
  PT.card = function (ctx, x, y, w, h, opts) {
    opts = opts || {};
    ctx.save();
    PT.rr(ctx, x, y, w, h, opts.r === undefined ? 8 : opts.r);
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, opts.top || PT.C.panelHi);
    g.addColorStop(1, opts.bottom || PT.C.panel);
    ctx.fillStyle = g; ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = opts.border || PT.C.line;
    ctx.stroke();
    ctx.restore();
  };

  /* 卡片标题行 */
  PT.cardTitle = function (ctx, x, y, w, text, right) {
    ctx.save();
    ctx.font = '600 13px ' + PT.font.ui;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = PT.C.gold;
    ctx.fillText(text, x, y);
    if (right) {
      ctx.font = '12px ' + PT.font.mono;
      ctx.fillStyle = PT.C.dim;
      ctx.textAlign = 'right';
      ctx.fillText(right, x + w, y);
    }
    ctx.restore();
  };

  PT.fitText = function (ctx, name, limit) {
    if (limit <= 0) return '';
    if (ctx.measureText(name).width <= limit) return name;
    const mark = '…';
    if (ctx.measureText(mark).width > limit) return '';
    const chars = Array.from(name);
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(chars.slice(0, mid).join('') + mark).width <= limit) lo = mid;
      else hi = mid - 1;
    }
    return chars.slice(0, lo).join('') + mark;
  };

  PT.text = function (ctx, s, x, y, font, color, align, maxWidth) {
    ctx.save();
    ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'middle';
    ctx.textAlign = align || 'left';
    ctx.fillText(maxWidth === undefined ? s : PT.fitText(ctx, s, maxWidth), x, y);
    ctx.restore();
  };

  /* -------------------- Shared Formatters -------------------- */
  // Chart and panel scripts call PT.fmt(value, digits) directly. Keep the
  // named formatters on the same function for PT.theme and other consumers.
  var fmt = PT.fmt = Object.assign(function (v, digits) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return Number(v).toFixed(digits === undefined ? 2 : digits);
  }, PT.fmt, {
    num: function (v, digits) {
      if (v === null || v === undefined || isNaN(v)) return '--';
      return Number(v).toFixed(digits || 0);
    },
    pct: function (v) {
      if (v === null || v === undefined || isNaN(v)) return '--%';
      return Math.round(Number(v)) + '%';
    },
    temp: function (v) {
      if (v === null || v === undefined || isNaN(v) || v <= 0) return '--°C';
      return Math.round(Number(v)) + '°C';
    },
    bytesRate: function (bps) {
      if (bps === null || bps === undefined || isNaN(bps) || bps < 0) return '0 B/s';
      var units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
      var u = 0;
      var val = Number(bps);
      while (val >= 1024 && u < units.length - 1) {
        val /= 1024;
        u++;
      }
      return val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2) + ' ' + units[u];
    },
    gb: function (mb) {
      if (mb === null || mb === undefined || isNaN(mb)) return '-- GB';
      return (Number(mb) / 1024).toFixed(1) + ' GB';
    }
  });
  PT.fmtSigned = function (v, digits) {
    var value = fmt(v, digits);
    return value === '--' || v < 0 ? value : '+' + value;
  };

  /* -------------------- DOM Application -------------------- */
  function applyAll() {
    var body = document.body;
    if (!body) return;

    THEMES.forEach(function (t) { body.classList.remove('theme-' + t); });
    body.classList.add('theme-' + state.theme);

    LAYOUTS.forEach(function (l) { body.classList.remove('layout-' + l); });
    body.classList.add('layout-' + state.layout);

    POSITIONS.forEach(function (p) { body.classList.remove('pos-' + p); });
    body.classList.add('pos-' + state.position);

    body.classList.toggle('no-blur', !state.blur);
    body.classList.toggle('hide-spark', !state.showSparkline);
    body.classList.toggle('hide-procs', !state.showProcesses);
    body.classList.toggle('hide-disk', !state.showDisk);
    body.classList.toggle('hide-temps', !state.showTemps);

    var rootEl = document.documentElement;
    rootEl.style.setProperty('--pt-scale', String(state.scale));
    rootEl.style.setProperty('--pt-opacity', String(state.opacity));
    if (state.accentColor) {
      rootEl.style.setProperty('--pt-accent-override', state.accentColor);
      body.classList.add('has-accent-override');
    } else {
      rootEl.style.removeProperty('--pt-accent-override');
      body.classList.remove('has-accent-override');
    }
  }

  function configure(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.theme && THEMES.indexOf(patch.theme) !== -1) state.theme = patch.theme;
    if (patch.layout && LAYOUTS.indexOf(patch.layout) !== -1) state.layout = patch.layout;
    if (patch.position && POSITIONS.indexOf(patch.position) !== -1) state.position = patch.position;
    if (typeof patch.scale === 'number') state.scale = Math.max(0.5, Math.min(2.0, patch.scale));
    if (typeof patch.opacity === 'number') state.opacity = Math.max(0.2, Math.min(1.0, patch.opacity));
    if (typeof patch.blur === 'boolean') state.blur = patch.blur;
    if (typeof patch.showSparkline === 'boolean') state.showSparkline = patch.showSparkline;
    if (typeof patch.showProcesses === 'boolean') state.showProcesses = patch.showProcesses;
    if (typeof patch.showDisk === 'boolean') state.showDisk = patch.showDisk;
    if (typeof patch.showTemps === 'boolean') state.showTemps = patch.showTemps;
    if (typeof patch.fpsTarget === 'number') state.fpsTarget = Math.max(1, Math.min(120, patch.fpsTarget));
    if (typeof patch.alertCpuTemp === 'number') state.alertCpuTemp = patch.alertCpuTemp;
    if (typeof patch.alertGpuTemp === 'number') state.alertGpuTemp = patch.alertGpuTemp;
    if (typeof patch.alertCpuLoad === 'number') state.alertCpuLoad = patch.alertCpuLoad;
    if (typeof patch.alertRamLoad === 'number') state.alertRamLoad = patch.alertRamLoad;
    if (patch.accentColor !== undefined) state.accentColor = patch.accentColor;

    applyAll();
  }

  /* -------------------- Alert Evaluation -------------------- */
  function evaluateAlerts(sample) {
    if (!sample) return { any: false, reasons: [] };
    var reasons = [];
    if (sample.cpu && sample.cpu.temp >= state.alertCpuTemp) {
      reasons.push('CPU ' + Math.round(sample.cpu.temp) + '°C');
    }
    if (sample.gpu && sample.gpu.temp >= state.alertGpuTemp) {
      reasons.push('GPU ' + Math.round(sample.gpu.temp) + '°C');
    }
    if (sample.cpu && sample.cpu.load >= state.alertCpuLoad) {
      reasons.push('CPU ' + Math.round(sample.cpu.load) + '%');
    }
    if (sample.ram && sample.ram.load >= state.alertRamLoad) {
      reasons.push('RAM ' + Math.round(sample.ram.load) + '%');
    }
    var any = reasons.length > 0;
    if (document.body) {
      document.body.classList.toggle('alert-active', any);
    }
    return { any: any, reasons: reasons };
  }

  /* -------------------- Wallpaper Engine Property Mapping -------------------- */
  function applyWEProperties(props) {
    if (!props) return;
    var patch = {};
    if (props.theme && props.theme.value !== undefined) patch.theme = String(props.theme.value);
    if (props.layout && props.layout.value !== undefined) patch.layout = String(props.layout.value);
    if (props.position && props.position.value !== undefined) patch.position = String(props.position.value);
    if (props.scale && props.scale.value !== undefined) patch.scale = Number(props.scale.value) / 100;
    if (props.opacity && props.opacity.value !== undefined) patch.opacity = Number(props.opacity.value) / 100;
    if (props.blur && props.blur.value !== undefined) patch.blur = Boolean(props.blur.value);
    if (props.showsparkline && props.showsparkline.value !== undefined) patch.showSparkline = Boolean(props.showsparkline.value);
    if (props.showprocesses && props.showprocesses.value !== undefined) patch.showProcesses = Boolean(props.showprocesses.value);
    if (props.showdisk && props.showdisk.value !== undefined) patch.showDisk = Boolean(props.showdisk.value);
    if (props.showtemps && props.showtemps.value !== undefined) patch.showTemps = Boolean(props.showtemps.value);
    if (props.fpstarget && props.fpstarget.value !== undefined) patch.fpsTarget = Number(props.fpstarget.value);
    if (props.alertcputemp && props.alertcputemp.value !== undefined) patch.alertCpuTemp = Number(props.alertcputemp.value);
    if (props.alertgputemp && props.alertgputemp.value !== undefined) patch.alertGpuTemp = Number(props.alertgputemp.value);
    if (props.accentcolor && props.accentcolor.value) {
      // WE color format: "r g b" normalized 0..1
      var parts = String(props.accentcolor.value).split(' ').map(Number);
      if (parts.length >= 3 && !isNaN(parts[0])) {
        var r = Math.round(parts[0] * 255);
        var g = Math.round(parts[1] * 255);
        var b = Math.round(parts[2] * 255);
        patch.accentColor = 'rgb(' + r + ',' + g + ',' + b + ')';
      }
    }
    configure(patch);
  }

  PT.theme = {
    state: state,
    THEMES: THEMES,
    LAYOUTS: LAYOUTS,
    POSITIONS: POSITIONS,
    configure: configure,
    applyAll: applyAll,
    evaluateAlerts: evaluateAlerts,
    applyWEProperties: applyWEProperties,
    fmt: fmt
  };
})(window);
