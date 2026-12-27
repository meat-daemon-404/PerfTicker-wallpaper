/* PerfTicker 壁纸 · 各面板绘制 */
(function () {
  const PT = window.PT, C = PT.C, F = PT.font;

  PT.tickOf = function (S) { return (S.connected && S.tick) ? S.tick : S.demo; };

  function titleStatus(ctx, x, cy, h, S, fontSize = 11, textOffset = 1) {
    PT.rr(ctx, x, cy - h / 2, 74, h, h / 2);
    ctx.fillStyle = S.connected ? 'rgba(0,192,139,0.14)' : 'rgba(255,169,64,0.14)'; ctx.fill();
    ctx.strokeStyle = S.connected ? C.down : C.warn; ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 12, cy, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = S.connected ? C.down : C.warn; ctx.fill();
    PT.text(ctx, S.connected ? 'LIVE' : '离线演示', x + 22, cy + textOffset, '600 ' + fontSize + 'px ' + F.mono, S.connected ? C.down : C.warn);
  }

  // A narrow portrait title needs separate hardware rows, not a smaller
  // copy of the whole desktop header. Keep the clock/status and brand
  // together on top, and fit the complete hardware names across the card.
  function drawPortraitTitle(ctx, r, S, cpu, gpu, clock, date) {
    const topH = Math.min(24, Math.max(14, r.h - 33));
    const rowH = (r.h - topH) / 3;
    const y = r.y + topH / 2, subY = r.y + topH + rowH / 2;
    const left = r.x + 12, right = r.x + r.w - 12, center = (left + right) / 2;
    const icon = Math.min(22, topH - 2);
    const small = Math.max(10, Math.min(11, Math.floor(rowH - 1)));
    const cpuSize = Math.max(10, Math.min(13, Math.floor(rowH - 1)));
    const clockFont = '600 ' + Math.min(22, topH - 2) + 'px ' + F.mono;
    ctx.font = clockFont;
    const pillX = right - ctx.measureText(clock).width - 74 - 8;

    // Use Canvas maxWidth (not ellipsis) if a hardware label is unusually long.
    function full(text, x, textY, font, color, align, available) {
      if (available <= 0) return;
      ctx.save();
      ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.textAlign = align;
      ctx.fillText(text, x, textY, available);
      ctx.restore();
    }
    ctx.fillStyle = C.gold;
    PT.rr(ctx, left, y - icon / 2, icon, icon, 4); ctx.fill();
    PT.text(ctx, 'P', left + icon / 2, y + 1, '700 ' + Math.min(15, icon - 2) + 'px ' + F.num, '#0a0d13', 'center');
    full('PerfTicker', left + icon + 8, y, '700 ' + Math.min(19, topH - 2) + 'px ' + F.ui,
      C.textHi, 'left', pillX - (left + icon + 8) - 8);
    PT.text(ctx, 'A 股行情终端 · 壁纸版', left, subY, small + 'px ' + F.ui, C.dim);
    full(cpu, center, subY + rowH, '600 ' + cpuSize + 'px ' + F.ui, C.txtHi2, 'center', right - left);
    full(gpu, center, subY + 2 * rowH, small + 'px ' + F.ui, C.dim, 'center', right - left);
    PT.text(ctx, clock, right, y, clockFont, C.textHi, 'right');
    PT.text(ctx, date, right, subY, small + 'px ' + F.mono, C.dim, 'right');
    const statusSize = topH < 18 ? 10 : 11;
    ctx.font = '600 ' + statusSize + 'px ' + F.mono; ctx.textBaseline = 'middle';
    const ink = ctx.measureText(S.connected ? 'LIVE' : '离线演示');
    const offset = Number.isFinite(ink.actualBoundingBoxAscent) && Number.isFinite(ink.actualBoundingBoxDescent)
      ? (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2 : 1;
    titleStatus(ctx, pillX, y, Math.min(20, topH - 2), S, statusSize, offset);
  }

  /* 顶部标题栏 */
  PT.drawTitleBar = function (ctx, r, S, compact) {
    const t = PT.tickOf(S);
    ctx.save();
    PT.rr(ctx, r.x, r.y, r.w, r.h, 10);
    const g = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
    g.addColorStop(0, '#141923'); g.addColorStop(1, '#0b0e15');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = C.line; ctx.stroke();

    const cy = r.y + r.h / 2;
    // 握手不等于有效采样；演示时沿用演示数据中的设备名称。
    const liveHello = S.connected && S.tick ? S.hello : null;
    const cpuName = liveHello ? liveHello.cpu : (t && t.cpuName) || 'CPU';
    const gpuName = (liveHello && liveHello.gpu) || (t && t.gpu && t.gpu.name) || '图形处理器';
    const d = new Date(S.clock || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const clockText = hh + ':' + mm + ':' + ss;
    const clockFont = '600 22px ' + F.mono;
    const pillW = 74;
    ctx.font = clockFont;
    const clockW = ctx.measureText(clockText).width;

    // Measure both hardware names before moving the status pill left.
    // Reflow only the portrait header when the three groups would collide.
    const dateText = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (!compact && r.w > 0) {
      ctx.font = '700 19px ' + F.ui;
      const brandW = ctx.measureText('PerfTicker').width;
      ctx.font = '11px ' + F.ui;
      const brandRight = 18 + Math.max(32 + brandW, 33 + ctx.measureText('A 股行情终端 · 壁纸版').width);
      const gpuW = ctx.measureText(gpuName).width;
      ctx.font = '600 13px ' + F.ui;
      const halfHardware = Math.max(ctx.measureText(cpuName).width, gpuW) / 2;
      if (r.w * 0.46 < brandRight + 12 + halfHardware
          || r.w * 0.54 < 18 + clockW + pillW + 24 + halfHardware) {
        drawPortraitTitle(ctx, r, S, cpuName, gpuName, clockText, dateText);
        ctx.restore();
        return;
      }
    }

    // 左侧品牌
    const lx = r.x + 18;
    ctx.fillStyle = C.gold;
    PT.rr(ctx, lx, cy - 11, 22, 22, 6); ctx.fill();
    PT.text(ctx, 'P', lx + 11, cy + 1, '700 15px ' + F.num, '#0a0d13', 'center');
    PT.text(ctx, 'PerfTicker', lx + 32, cy - 7, '700 19px ' + F.ui, C.textHi);
    PT.text(ctx, 'A 股行情终端 · 壁纸版', lx + 33, cy + 11, '11px ' + F.ui, C.dim);

    // 中部 CPU / GPU
    const cx = r.x + r.w * 0.46;
    ctx.textAlign = 'center';
    PT.text(ctx, cpuName, cx, cy - 8, '600 13px ' + F.ui, C.txtHi2, 'center');
    PT.text(ctx, gpuName, cx, cy + 10, '11px ' + F.ui, C.dim, 'center');

    // 右侧状态 + 时钟
    const rx = r.x + r.w - 18;
    PT.text(ctx, clockText, rx, cy - 7, clockFont, C.textHi, 'right');
    PT.text(ctx, dateText, rx, cy + 13, '10px ' + F.mono, C.dim, 'right');

    // 连接状态胶囊
    const pillX = rx - clockW - pillW - 12;
    titleStatus(ctx, pillX, cy, 20, S);
    ctx.restore();
  };

  // 数字与单位字号不同。必须在还原字体之前测量数字宽度。
  function drawValue(ctx, value, unit, x, y, height, unitSize) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(height * 0.30) + 'px ' + F.num;
    ctx.fillStyle = C.textHi;
    ctx.fillText(value, x, y);
    if (unit) {
      const width = ctx.measureText(value).width;
      ctx.font = unitSize + 'px ' + F.ui;
      ctx.fillStyle = C.dim;
      ctx.fillText(unit, x + width + 4, y + 4);
    }
    ctx.restore();
  }

  /* 三大指数卡片 */
  PT.drawIndexCards = function (ctx, r, S, codes, compact) {
    const t = PT.tickOf(S);
    const gap = 12;
    const n = codes.length;
    const cw = (r.w - gap * (n - 1)) / n;
    let metrics = (t && t.metrics) || [];
    for (let i = 0; i < n; i++) {
      const x = r.x + i * (cw + gap);
      PT.card(ctx, x, r.y, cw, r.h);
      const m = metrics.find(mm => mm.code === codes[i]) || {};
      const chg = m.chg || 0;
      const col = PT.changeColor(chg, t && t.redUp);
      PT.text(ctx, m.name || codes[i], x + 16, r.y + (compact ? 14 : 20), '12px ' + F.ui, C.dim);
      // 大数值
      const dec = m.decimals === undefined ? 2 : m.decimals;
      drawValue(ctx, PT.fmt(m.value, dec), m.unit, x + 16, r.y + (compact ? 35 : r.h * 0.46), r.h, 12);
      // 涨跌
      const chgText = m.chgText || ((chg >= 0 ? '+' : '') + PT.fmt(chg, dec) + '  ' + (m.chgPct >= 0 ? '+' : '') + PT.fmt(m.chgPct || 0, 2) + '%');
      PT.text(ctx, chgText, x + 16, r.y + (compact ? 56 : r.h * 0.70), '600 13px ' + F.num, col);
      // 走势
      if (m.spark && m.spark.length > 1) {
        if (compact) PT.drawSpark(ctx, x + cw * 0.64, r.y + r.h - 30, cw * 0.36 - 12, 20, m.spark, col);
        else PT.drawSpark(ctx, x + 12, r.y + r.h - 34, cw - 24, 26, m.spark, col);
      }
    }
  };

  /* 当前标的详情 */
  PT.drawInstrument = function (ctx, r, S, compact) {
    const t = PT.tickOf(S);
    PT.card(ctx, r.x, r.y, r.w, r.h);
    const m = (t && t.selected) || {};
    PT.text(ctx, m.name || '—', r.x + 16, r.y + 22, '600 14px ' + F.ui, C.gold);
    PT.text(ctx, m.code || '', r.x + r.w - 16, r.y + 22, '12px ' + F.mono, C.dim, 'right');
    const dec = m.decimals === undefined ? 2 : m.decimals;
    const chg = m.chg || 0;
    const col = PT.changeColor(chg, t && t.redUp);
    drawValue(ctx, PT.fmt(m.value, dec), m.unit, r.x + 16, r.y + r.h * 0.48, r.h, 13);
    PT.text(ctx, (m.chgText || PT.fmtSigned(chg, dec)), r.x + 16, r.y + r.h * 0.74, '600 14px ' + F.num, col);
    // 高/低
    const high = '高 ' + PT.fmt(m.highPct === undefined ? 0 : m.highPct, 2) + '%';
    const low = '低 ' + PT.fmt(m.lowPct === undefined ? 0 : m.lowPct, 2) + '%';
    const detailY = r.y + r.h * 0.74, detailFont = '11px ' + F.mono;
    if (compact) {
      ctx.save();
      ctx.font = detailFont;
      const right = r.x + r.w - 16, highX = right - ctx.measureText(low).width - 10;
      ctx.restore();
      PT.text(ctx, high, highX, detailY, detailFont, C.dim, 'right');
      PT.text(ctx, low, right, detailY, detailFont, C.dim, 'right');
    } else {
      PT.text(ctx, high, r.x + r.w * 0.55, detailY, detailFont, C.dim);
      PT.text(ctx, low, r.x + r.w * 0.78, detailY, detailFont, C.dim);
    }
  };

  /* 处理器核心网格 */
  PT.drawCores = function (ctx, r, S, compact) {
    const t = PT.tickOf(S);
    PT.card(ctx, r.x, r.y, r.w, r.h);
    const pct = (t && t.coresPct) || [];
    const width = r.w - 32;
    const top = r.y + (compact ? 30 : 38), availH = r.h - (compact ? 36 : 50);
    const maxRowsCols = Math.ceil(pct.length / 2);
    let cols = Math.min(compact ? Math.floor(width / 15) : 12, maxRowsCols);
    // Ordinary bars reserve 14 px below each row start. Reflow only when
    // that leaves no room for positive load height, keeping compact unchanged.
    const dense = !compact && pct.length > 0 && availH <= 14 * Math.ceil(pct.length / cols);
    let title = pct.length ? (pct.length + ' 核') : '';
    if (!dense) PT.cardTitle(ctx, r.x + 16, r.y + 20, width, '处理器核心', title);
    if (!pct.length) return;
    ctx.save();
    let denseLabels = false;
    if (dense) {
      const fit = minWidth => Math.min(maxRowsCols, Math.max(1, Math.floor(width / minWidth)));
      ctx.font = '9px ' + F.mono;
      cols = fit(Math.max(15, ctx.measureText(String(pct.length)).width + 4));
      denseLabels = availH >= 15 * Math.ceil(pct.length / cols);
      if (!denseLabels) {
        cols = fit(12);
        title += ' · 编号隐藏';
      }
      PT.cardTitle(ctx, r.x + 16, r.y + 20, width, '处理器核心', title);
    }
    const rows = Math.ceil(pct.length / cols);
    const cellW = width / cols;
    const cellH = availH / rows;
    const labels = dense ? denseLabels : (!compact || cellH >= 14);
    const insetY = dense ? Math.min(2, cellH / 4) : 2;
    const trackH = dense ? cellH - (labels ? 14 : 2 * insetY)
      : compact ? Math.max(1, cellH - (labels ? 10 : 2)) : cellH - 12;
    for (let i = 0; i < pct.length; i++) {
      const c = i % cols, ro = Math.floor(i / cols);
      const x = r.x + 16 + c * cellW;
      const y = top + ro * cellH;
      const v = PT.clamp(pct[i] / 100, 0, 1);
      const bh = ((compact || dense) ? trackH : cellH - 14) * v;
      // 轨道
      ctx.fillStyle = C.panelSoft;
      ctx.fillRect(x + 2, y + insetY, cellW - 6, trackH);
      // 值
      const col = v > 0.75 ? C.up : v > 0.4 ? C.warn : C.down;
      ctx.fillStyle = col;
      ctx.fillRect(x + 2, y + insetY + (trackH - bh), cellW - 6, bh);
      if (labels) {
        ctx.font = '9px ' + F.mono; ctx.fillStyle = C.dim; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(String(i + 1), x + cellW / 2, y + cellH - (compact ? 9 : 11));
      }
    }
    ctx.restore();
  };

  /* 五档盘口（活跃进程 Top） */
  PT.drawBook = function (ctx, r, S) {
    const t = PT.tickOf(S);
    PT.card(ctx, r.x, r.y, r.w, r.h);
    PT.cardTitle(ctx, r.x + 16, r.y + 20, r.w - 32, '五档盘口 · 活跃进程');
    // 每行同时显示进程名和内存，两行文字需要留出足够高度。
    const capacity = Math.max(0, Math.floor((r.h - 46) / 28));
    const rows = ((t && t.book) || []).slice(0, Math.min(8, capacity));
    if (!rows.length) return;
    const top = r.y + 38, rowH = (r.h - 46) / rows.length;
    const maxCpu = Math.max(1, ...rows.map(p => p.cpu || 0));
    const nameX = r.x + 16, barX = r.x + r.w * 0.52, barW = r.w * 0.28;
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i];
      const y = top + i * rowH;
      const cy = y + rowH / 2;
      PT.text(ctx, p.name || ('PID ' + p.pid), nameX, cy - 6, '12px ' + F.ui, C.txt, 'left', barX - nameX - 6);
      PT.text(ctx, (p.mem >= 1024 ? (p.mem / 1024).toFixed(1) + 'G' : Math.round(p.mem || 0) + 'M'), r.x + 16, cy + 8, '10px ' + F.mono, C.fade);
      // 条
      PT.hBar(ctx, barX, cy - 2.5, barW, 5, (p.cpu || 0) / maxCpu, (p.cpu > 20 ? C.up : C.gold));
      PT.text(ctx, PT.fmt(p.cpu, 1) + '%', r.x + r.w - 16, cy, '600 12px ' + F.num, p.cpu > 20 ? C.up : C.txtHi2, 'right');
    }
  };

  /* 逐笔成交 / 事件 */
  PT.drawTape = function (ctx, r, S) {
    const t = PT.tickOf(S);
    PT.card(ctx, r.x, r.y, r.w, r.h);
    PT.cardTitle(ctx, r.x + 16, r.y + 20, r.w - 32, '逐笔成交 · 事件');
    const list = (t && t.tape) || [];
    if (!list.length) return;
    const rowH = 16.5;
    const maxRows = Math.max(1, Math.floor((r.h - 46) / rowH));
    const rows = list.slice(0, maxRows);
    const top = r.y + 38;
    const textX = r.x + 72, textMaxW = r.w - 72 - 16;
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i];
      const y = top + i * rowH + rowH / 2;
      PT.text(ctx, e.time || '', r.x + 16, y, '10px ' + F.mono, C.fade);
      // 截断超长文本
      ctx.save();
      ctx.font = '11px ' + F.ui;
      let txt = e.text || '';
      if (ctx.measureText(txt).width > textMaxW) {
        while (txt.length > 1 && ctx.measureText(txt + '…').width > textMaxW) txt = txt.slice(0, -1);
        txt += '…';
      }
      ctx.restore();
      PT.text(ctx, txt, textX, y, '11px ' + F.ui, PT.tapeColor(e.color));
    }
  };

  /* 营收中心 */
  PT.drawEconomy = function (ctx, r, S) {
    const t = PT.tickOf(S);
    PT.card(ctx, r.x, r.y, r.w, r.h);
    PT.cardTitle(ctx, r.x + 16, r.y + 20, r.w - 32, '营收中心', '模拟能耗成本');
    const e = (t && t.econ) || {};
    PT.text(ctx, '¥ ' + PT.fmt(e.total || 0, 2), r.x + 16, r.y + r.h * 0.46, '700 ' + Math.round(r.h * 0.26) + 'px ' + F.num, C.goldSoft);
    PT.text(ctx, '¥' + PT.fmt(e.rate || 0, 2) + ' / 时  ·  峰值 ¥' + PT.fmt(e.peak || 0, 2), r.x + 16, r.y + r.h * 0.70, '11px ' + F.mono, C.dim);
    const parts = e.parts || [];
    let px = r.x + 16, py = r.y + r.h - 22;
    const pw = (r.w - 32) / Math.max(1, parts.length);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const frac = p.full ? PT.clamp((p.net || 0) / p.full, 0, 1) : 0;
      PT.hBar(ctx, px, py, pw - 10, 4, frac, C.blue);
      ctx.font = '9px ' + F.ui; ctx.fillStyle = C.fade; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText((p.name || '').slice(0, 4), px, py + 6);
      px += pw;
    }
  };
})();
