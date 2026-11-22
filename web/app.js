(function () {
  'use strict';
  const C = window.BikeCore;
  if (!C) { document.getElementById('load-status').textContent = 'core.js 未加载'; return; }
  const $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const COLORS = { mint: '#6ce5c2', violet: '#b3a4ff', gold: '#f3c97c', grid: '#293845', muted: '#a0b2c1', ink: '#edf4f8', bg: '#121c27' };
  const state = { prepared: null, filters: {}, rows: [], experiment: null, ready: false, lastQuery: '', analysis: null, selectedPoint: null, hoverPoint: null, scatterKey: 'temp', scatterPoints: [], scatterFrame: null, bookmarks: [], charts: {}, brush: null };
  const fmt = (value, digits = 0) => value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const pct = value => value === null ? '不可定义' : fmt(value * 100, 1) + '%';
  const hour = v => String(v).padStart(2, '0') + ':00';
  function el(tag, attrs, text) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => key === 'className' ? node.className = value : node.setAttribute(key, value));
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    Object.entries(attrs || {}).forEach(([key, value]) => node.setAttribute(key, value));
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function text(svg, x, y, content, attrs) {
    const node = svgEl('text', Object.assign({ x, y, fill: COLORS.muted, 'font-size': 10, 'text-anchor': 'middle' }, attrs), content);
    svg.append(node); return node;
  }
  let toastTimer;
  function toast(message) {
    $('toast').textContent = message; $('toast').hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
  }
  function empty(id, title, note) {
    const box = el('div', { className: 'chart-empty' });
    box.append(el('strong', {}, title), el('span', {}, note || '没有可用记录，不补零。'));
    $(id).replaceChildren(box);
  }
  function makeChart(id, key, label, width = 720, height = 275) {
    const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, role: ['daily', 'heatmap', 'weather', 'composition'].includes(key) ? 'group' : 'img', 'aria-label': label, 'font-family': 'Segoe UI,Microsoft YaHei,Arial,sans-serif' });
    svg.append(svgEl('title', {}, label));
    $(id).replaceChildren(svg); state.charts[key] = { svg, width, height, label };
    return svg;
  }
  function axes(svg, width, height, max, options = {}) {
    const p = { left: options.left || 52, right: 18, top: 27, bottom: options.bottom || 44 };
    const w = width - p.left - p.right, h = height - p.top - p.bottom;
    const yMax = max > 0 ? max * 1.12 : 1;
    const y = value => p.top + h - value / yMax * h;
    for (let i = 0; i <= 4; i++) {
      const value = yMax * i / 4, py = y(value);
      svg.append(svgEl('line', { x1: p.left, x2: width - p.right, y1: py, y2: py, stroke: COLORS.grid, 'stroke-dasharray': '3 5' }));
      text(svg, p.left - 9, py + 3, fmt(value, max < 5 ? 1 : 0), { 'text-anchor': 'end' });
    }
    text(svg, p.left, 13, options.yTitle || '次 / 记录', { 'text-anchor': 'start', fill: '#d4e0e8' });
    return { p, w, h, y, yMax };
  }
  function pathFrom(items, x, y, valueKey, contiguous) {
    let path = '', previous = null;
    items.forEach(item => {
      const move = !previous || (contiguous && !contiguous(previous, item));
      path += `${move ? 'M' : 'L'}${x(item).toFixed(2)},${y(item[valueKey]).toFixed(2)} `;
      previous = item;
    });
    return path;
  }
  function svgAction(node, label, handler) {
    node.setAttribute('tabindex', '0'); node.setAttribute('role', 'button'); node.setAttribute('aria-label', label);
    node.classList.add('svg-action');
    node.addEventListener('click', handler);
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); const parentId = node.closest('.chart').id;
        handler();
        const chart = $(parentId), next = [...chart.querySelectorAll('[role="button"]')].find(item => item.getAttribute('aria-label') === label);
        (next || chart.querySelector('[role="button"]'))?.focus();
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const nodes = [...node.ownerSVGElement.querySelectorAll('[role="button"]')], current = nodes.indexOf(node);
        const x = Number(node.getAttribute('x')), y = Number(node.getAttribute('y'));
        const candidates = nodes.filter(item => {
          const dx = Number(item.getAttribute('x')) - x, dy = Number(item.getAttribute('y')) - y;
          return event.key === 'ArrowLeft' ? dy === 0 && dx < 0 : event.key === 'ArrowRight' ? dy === 0 && dx > 0 : event.key === 'ArrowUp' ? dx === 0 && dy < 0 : dx === 0 && dy > 0;
        }).sort((a, b) => Math.hypot(Number(a.getAttribute('x')) - x, Number(a.getAttribute('y')) - y) - Math.hypot(Number(b.getAttribute('x')) - x, Number(b.getAttribute('y')) - y));
        (candidates[0] || nodes[Math.max(0, Math.min(nodes.length - 1, current + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)))])?.focus();
      }
    });
  }
  function contextRows(overrides) {
    return C.filterRows(state.prepared.hours, Object.assign({}, state.filters, overrides));
  }
  function patchFilters(patch, announce) {
    state.filters = C.sanitizeFilters(Object.assign({}, state.filters, patch), state.prepared.extent);
    state.selectedPoint = null; state.hoverPoint = null;
    render(); if (announce) toast(announce);
  }
  function filterDescription() {
    const f = state.filters;
    return `${f.start || '不限'} 至 ${f.end || '不限'}；${f.workingday === 'all' ? '全部日类型' : f.workingday === '1' ? '工作日' : '非工作日'}；${f.weather === 'all' ? '全部天气' : '天气 ' + f.weather}；${f.weekday === 'all' ? '全部星期' : C.WEEKDAYS[Number(f.weekday)]}；${hour(f.hourStart)}–${hour(f.hourEnd)}；${C.CATEGORIES[f.category]}`;
  }
  function syncControls() {
    const f = state.filters;
    const map = { 'date-start': 'start', 'date-end': 'end', workingday: 'workingday', weather: 'weather', category: 'category', weekday: 'weekday', 'hour-start': 'hourStart', 'hour-end': 'hourEnd' };
    Object.entries(map).forEach(([id, key]) => { $(id).value = f[key]; });
    ['date-start', 'date-end'].forEach(id => { $(id).min = state.prepared.extent[0]; $(id).max = state.prepared.extent[1]; });
    $('hour-label').textContent = `${String(f.hourStart).padStart(2, '0')}–${String(f.hourEnd).padStart(2, '0')} 时`;
    const chips = [];
    const chip = (label, callback) => { const b = el('button', { className: 'chip', type: 'button', 'aria-label': '清除条件：' + label }, label + ' ×'); b.addEventListener('click', callback); chips.push(b); };
    chip(`${f.start || '不限'} → ${f.end || '不限'}`, () => patchFilters({ start: state.prepared.extent[0], end: state.prepared.extent[1] }));
    if (f.workingday !== 'all') chip(f.workingday === '1' ? '工作日' : '非工作日', () => patchFilters({ workingday: 'all' }));
    if (f.weather !== 'all') chip('天气 ' + f.weather, () => patchFilters({ weather: 'all' }));
    if (f.weekday !== 'all') chip(C.WEEKDAYS[Number(f.weekday)], () => patchFilters({ weekday: 'all' }));
    if (f.hourStart !== 0 || f.hourEnd !== 23) chip(`${hour(f.hourStart)}–${hour(f.hourEnd)}`, () => patchFilters({ hourStart: 0, hourEnd: 23 }));
    if (f.category !== 'cnt') chip(C.CATEGORIES[f.category], () => patchFilters({ category: 'cnt' }));
    else chips.push(el('span', { className: 'chip static' }, '全部用户 · cnt'));
    $('chips').replaceChildren(...chips);
    $('sample-count').textContent = `${fmt(state.rows.length)} / ${fmt(state.prepared.hours.length)} 条小时记录 · ${new Set(state.rows.map(r => r.dteday)).size} 个观测日`;
    $('empty-state').hidden = state.rows.length > 0 || !state.ready;
    document.querySelectorAll('[data-category]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.category === f.category)); });
  }
  function renderKpis() {
    const summary = C.summarize(state.rows, state.filters.category);
    const groups = C.group(state.rows, ['hr'], state.filters.category).sort((a, b) => b.mean - a.mean || a.hr - b.hr);
    const peak = groups[0];
    const cards = [
      [C.CATEGORIES[state.filters.category] + ' · 需求合计', summary.n ? fmt(summary.total) : '—', '次', `Σ ${state.filters.category} · n=${fmt(summary.n)} 条记录`],
      ['实际样本 · 小时均值', fmt(summary.mean, 1), '次 / 记录', summary.n ? `${fmt(summary.total)} ÷ ${fmt(summary.n)}，不补缺失为 0` : '分母为 0，均值不可定义'],
      ['观察到的高峰小时', peak ? hour(peak.hr) : '—', '', peak ? `该小时均值 ${fmt(peak.mean, 1)}，n=${fmt(peak.n)}` : '没有可用小时记录'],
      ['注册用户 · 构成占比', summary.n ? pct(summary.registeredShare) : '—', '', 'registered / (casual + registered) · 同一筛选记录']
    ];
    $('kpis').replaceChildren(...cards.map(([label, value, unit, note]) => {
      const card = el('article', { className: 'kpi' }), v = el('div', { className: 'kpi-value' }, value);
      if (unit) v.append(el('small', {}, unit));
      card.append(el('div', { className: 'kpi-label' }, label), v, el('p', { className: 'kpi-note' }, note));
      return card;
    }));
  }
  function renderDaily() {
    const rows = contextRows({ start: '', end: '' }), daily = C.group(rows, ['dteday'], state.filters.category);
    $('daily-caption').textContent = `概览上下文 n=${fmt(rows.length)} 条小时记录 / ${daily.length} 个观测日；保留日类型、天气、星期和小时条件，仅忽略日期筛选。纵轴：${C.CATEGORIES[state.filters.category]}日内已筛选小时合计；亮色区间为当前日期筛选。`;
    $('brush-status').textContent = '';
    if (!daily.length) { empty('daily-chart', '当前上下文无日需求记录'); return; }
    const W = 1040, H = 285, svg = makeChart('daily-chart', 'daily', '日需求走势与日期刷选', W, H);
    const a = axes(svg, W, H, Math.max(...daily.map(d => d.sum)), { yTitle: '日内合计 / 次', left: 60 });
    const lo = Date.parse(daily[0].dteday + 'T00:00:00Z'), hi = Date.parse(daily[daily.length - 1].dteday + 'T00:00:00Z'), span = hi - lo;
    const x = item => span ? a.p.left + (Date.parse(item.dteday + 'T00:00:00Z') - lo) / span * a.w : a.p.left + a.w / 2;
    const selected = daily.filter(d => (!state.filters.start || d.dteday >= state.filters.start) && (!state.filters.end || d.dteday <= state.filters.end));
    if (selected.length) {
      const firstX = x(selected[0]), lastX = x(selected[selected.length - 1]);
      svg.append(svgEl('rect', { x: firstX - 2, y: a.p.top, width: Math.max(4, lastX - firstX + 4), height: a.h, fill: COLORS.mint, opacity: .055 }));
    }
    const continuous = (prev, next) => C.dateDistance(prev.dteday, next.dteday) === 1;
    svg.append(svgEl('path', { d: pathFrom(daily, x, a.y, 'sum', continuous), fill: 'none', stroke: '#486170', 'stroke-width': 1.6 }));
    svg.append(svgEl('path', { d: pathFrom(selected, x, a.y, 'sum', continuous), fill: 'none', stroke: COLORS.mint, 'stroke-width': 2 }));
    daily.forEach(d => {
      const active = selected.includes(d);
      const point = svgEl('circle', { cx: x(d), cy: a.y(d.sum), r: daily.length < 50 ? 3 : 1.7, fill: active ? COLORS.mint : '#63808e' });
      point.append(svgEl('title', {}, `${d.dteday} · ${fmt(d.sum)} 次 · n=${d.n} 小时记录`)); svg.append(point);
    });
    const ticks = [...new Set(Array.from({ length: Math.min(6, daily.length) }, (_, i) => Math.round(i * (daily.length - 1) / Math.max(1, Math.min(6, daily.length) - 1))))];
    ticks.forEach(i => text(svg, x(daily[i]), H - 17, daily[i].dteday));
    svg.setAttribute('tabindex', '0'); svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', `日期刷选。${daily.length} 个观测日期，左右键移动，Shift 加方向键扩选，Enter 应用日期范围。`);
    const brush = svgEl('rect', { x: 0, y: a.p.top, width: 0, height: a.h, fill: COLORS.mint, 'fill-opacity': .15, stroke: COLORS.mint, 'stroke-width': 1, 'pointer-events': 'none', visibility: 'hidden' });
    svg.append(brush);
    const nearest = px => daily.reduce((best, d, i) => Math.abs(x(d) - px) < Math.abs(x(daily[best]) - px) ? i : best, 0);
    const coord = event => new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse()).x;
    let anchor = null, cursor = Math.max(0, daily.findIndex(d => d.dteday >= state.filters.start)), drag = false;
    function drawSelection(start, end) {
      const min = Math.min(start, end), max = Math.max(start, end), left = x(daily[min]);
      brush.setAttribute('x', left - 2); brush.setAttribute('width', Math.max(4, x(daily[max]) - left + 4)); brush.setAttribute('visibility', 'visible');
      $('brush-status').textContent = `${daily[min].dteday} → ${daily[max].dteday}`;
    }
    function apply() { if (anchor === null) anchor = cursor; const min = Math.min(anchor, cursor), max = Math.max(anchor, cursor); patchFilters({ start: daily[min].dteday, end: daily[max].dteday }, '已应用日期刷选'); }
    svg.style.touchAction = 'pan-y';
    svg.addEventListener('pointerdown', event => {
      if (event.button !== 0 || coord(event) < a.p.left || coord(event) > W - a.p.right) return;
      anchor = cursor = nearest(coord(event)); drag = true; svg.setPointerCapture(event.pointerId); svg.focus(); drawSelection(anchor, cursor);
    });
    svg.addEventListener('pointermove', event => { if (drag) { cursor = nearest(coord(event)); drawSelection(anchor, cursor); } });
    svg.addEventListener('pointerup', event => { if (drag) { drag = false; if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId); apply(); } });
    svg.addEventListener('pointercancel', () => { drag = false; anchor = null; brush.setAttribute('visibility', 'hidden'); $('brush-status').textContent = '刷选已取消'; });
    svg.addEventListener('keydown', event => {
      if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault(); if (event.shiftKey && anchor === null) anchor = cursor;
        cursor = Math.max(0, Math.min(daily.length - 1, cursor + (event.key === 'ArrowRight' ? 1 : -1)));
        if (!event.shiftKey) anchor = cursor; drawSelection(anchor, cursor);
      } else if (event.key === 'Enter') { event.preventDefault(); apply(); $('daily-chart').querySelector('svg')?.focus(); }
      else if (event.key === 'Escape') { anchor = null; brush.setAttribute('visibility', 'hidden'); $('brush-status').textContent = '刷选已取消；当前筛选未改变'; }
    });
  }
  function renderHourly() {
    const groups = C.group(state.rows, ['workingday', 'hr'], state.filters.category);
    $('hourly-caption').textContent = `当前筛选 n=${fmt(state.rows.length)}。各小时/日类型独立均值 = 合计 / 该组实际记录数；工作日依据 workingday 字段，不等同周一至周五。`;
    if (!groups.length) { empty('hourly-chart', '没有小时曲线样本'); return; }
    const W = 720, H = 275, svg = makeChart('hourly-chart', 'hourly', '工作日与非工作日24小时均值曲线', W, H);
    const a = axes(svg, W, H, Math.max(...groups.map(g => g.mean)));
    const x = g => a.p.left + g.hr / 23 * a.w;
    for (let h = 0; h < 24; h += 3) text(svg, x({ hr: h }), H - 17, String(h).padStart(2, '0'));
    text(svg, x({ hr: 23 }), H - 17, '23');
    [1, 0].forEach(type => {
      const data = groups.filter(g => g.workingday === type), color = type === 1 ? COLORS.mint : COLORS.violet;
      svg.append(svgEl('path', { d: pathFrom(data, x, a.y, 'mean', (p, n) => n.hr - p.hr === 1), stroke: color, 'stroke-width': 2.4, fill: 'none' }));
      data.forEach(g => { const point = svgEl('circle', { cx: x(g), cy: a.y(g.mean), r: 3.3, fill: color }); point.append(svgEl('title', {}, `${type ? '工作日' : '非工作日'} ${hour(g.hr)} · 均值 ${fmt(g.mean, 2)} · n=${g.n}`)); svg.append(point); });
    });
    text(svg, W - 20, H - 2, '小时（0–23）', { 'text-anchor': 'end' });
  }
  function renderHeatmap() {
    const rows = contextRows({ weekday: 'all', hourStart: 0, hourEnd: 23 });
    const groups = C.group(rows, ['weekday', 'hr'], state.filters.category), lookup = new Map(groups.map(g => [`${g.weekday}|${g.hr}`, g]));
    $('heatmap-caption').textContent = `上下文 n=${fmt(rows.length)}；保留日期、日类型、天气，忽略星期与小时筛选，以便重新选择。每格为实际记录均值；边框标记当前星期/小时条件。`;
    if (!groups.length) { empty('heatmap-chart', '没有热力图上下文'); return; }
    const W = 720, H = 275, svg = makeChart('heatmap-chart', 'heatmap', '星期小时需求热力图，点击单元格联动', W, H);
    const left = 47, top = 28, cw = (W - left - 12) / 24, ch = 27;
    const max = Math.max(...groups.map(g => g.mean));
    for (let h = 0; h < 24; h += 2) text(svg, left + (h + .5) * cw, 16, String(h).padStart(2, '0'));
    for (let d = 0; d < 7; d++) {
      text(svg, left - 10, top + d * ch + 18, C.WEEKDAYS[d], { 'text-anchor': 'end' });
      for (let h = 0; h < 24; h++) {
        const item = lookup.get(`${d}|${h}`), t = item && max ? Math.sqrt(item.mean / max) : 0;
        const rgb = item ? `rgb(${Math.round(27 + 81 * t)},${Math.round(53 + 176 * t)},${Math.round(61 + 133 * t)})` : '#172630';
        const selected = (state.filters.weekday === 'all' || Number(state.filters.weekday) === d) && h >= state.filters.hourStart && h <= state.filters.hourEnd;
        const explicit = state.filters.weekday !== 'all' || state.filters.hourStart !== 0 || state.filters.hourEnd !== 23;
        const rect = svgEl('rect', { x: left + h * cw + 1, y: top + d * ch + 1, width: cw - 3, height: ch - 3, rx: 2, fill: rgb, stroke: selected && explicit ? COLORS.gold : 'none', 'stroke-width': 1.5, opacity: selected ? 1 : .55 });
        const label = `${C.WEEKDAYS[d]} ${hour(h)} · ` + (item ? `均值 ${fmt(item.mean, 2)}，n=${item.n}` : '无记录');
        rect.append(svgEl('title', {}, label));
        if (item) svgAction(rect, label + '，筛选该星期与小时', () => {
          const same = state.filters.weekday === String(d) && state.filters.hourStart === h && state.filters.hourEnd === h;
          patchFilters(same ? { weekday: 'all', hourStart: 0, hourEnd: 23 } : { weekday: String(d), hourStart: h, hourEnd: h }, same ? '已清除热力图选择' : `已选择${C.WEEKDAYS[d]} ${hour(h)}`);
        });
        svg.append(rect);
        if (!item) text(svg, left + (h + .5) * cw, top + d * ch + 17, '–', { fill: '#667d8c', 'pointer-events': 'none', 'font-size': 9 });
      }
    }
    text(svg, left, 244, '均值单位：次 / 真实小时记录；无样本单元格不参与分母', { 'text-anchor': 'start' });
    text(svg, W - 14, 262, '小时（0–23）', { 'text-anchor': 'end' });
  }
  function renderWeather() {
    const rows = contextRows({ weather: 'all' }), groups = C.group(rows, ['weathersit'], state.filters.category);
    $('weather-caption').textContent = `上下文 n=${fmt(rows.length)}；保留其他条件，仅忽略天气筛选。柱高 = 该天气组小时均值；样本量不同，未控制混杂因素。`;
    if (!groups.length) { empty('weather-chart', '没有天气比较上下文'); return; }
    const W = 720, H = 285, svg = makeChart('weather-chart', 'weather', '天气组小时均值柱图，点击联动天气', W, H);
    const a = axes(svg, W, H, Math.max(...groups.map(g => g.mean)), { bottom: 52 });
    const band = a.w / 4;
    for (let code = 1; code <= 4; code++) {
      const g = groups.find(item => item.weathersit === code), x = a.p.left + (code - .5) * band;
      text(svg, x, H - 25, '天气 ' + code);
      text(svg, x, H - 8, g ? `n=${fmt(g.n)}` : 'n=0 · 无记录', { 'font-size': 9 });
      if (!g) { text(svg, x, a.p.top + a.h - 10, '—'); continue; }
      const active = state.filters.weather === 'all' || Number(state.filters.weather) === code;
      const y = a.y(g.mean), barHeight = a.p.top + a.h - y;
      const rect = svgEl('rect', { x: x - band * .24, y: g.mean === 0 ? y - 8 : y, width: band * .48, height: g.mean === 0 ? 8 : barHeight, rx: 4, fill: g.mean === 0 ? 'transparent' : code % 2 ? COLORS.mint : COLORS.violet, opacity: active ? .8 : .27, stroke: Number(state.filters.weather) === code ? COLORS.gold : 'none', 'stroke-width': 2 });
      rect.append(svgEl('title', {}, `天气 ${code} · 合计 ${g.sum} · 均值 ${fmt(g.mean, 2)} · n=${g.n}`));
      svgAction(rect, `天气 ${code}，均值 ${fmt(g.mean, 2)}，n=${g.n}；点击联动`, () => patchFilters({ weather: state.filters.weather === String(code) ? 'all' : String(code) }, '已更新天气筛选'));
      svg.append(rect); text(svg, x, y - 9, fmt(g.mean, 1), { fill: active ? COLORS.ink : COLORS.muted, 'font-size': 11 });
    }
  }
  function renderComposition() {
    const s = C.summarize(state.rows, state.filters.category), total = s.casual + s.registered;
    $('composition-caption').textContent = `当前 n=${fmt(s.n)} 条记录；casual=${fmt(s.casual)}，registered=${fmt(s.registered)}。构成分母=${fmt(total)} 次需求，不是人数或独立用户数。`;
    if (!s.n || !total) { empty('composition-chart', s.n ? '需求为 0，构成占比不可定义' : '没有用户构成样本'); return; }
    const W = 680, H = 190, svg = makeChart('composition-chart', 'composition', '当前筛选临时与注册用户需求构成', W, H);
    const x = 20, y = 69, w = W - 40, ratio = s.casual / total;
    text(svg, x, 29, '同一批记录中的需求构成', { 'text-anchor': 'start', fill: COLORS.ink, 'font-size': 12 });
    [['casual', s.casual, COLORS.violet, x, w * ratio], ['registered', s.registered, COLORS.mint, x + w * ratio, w * (1 - ratio)]].forEach(([category, value, color, left, width]) => {
      if (width <= 0) return;
      const rect = svgEl('rect', { x: left, y, width, height: 38, rx: 2, fill: color });
      rect.append(svgEl('title', {}, `${C.CATEGORIES[category]} · ${fmt(value)} 次 · ${pct(value / total)}`));
      svgAction(rect, '切换到' + C.CATEGORIES[category], () => patchFilters({ category })); svg.append(rect);
    });
    text(svg, x, 141, `临时用户 ${pct(ratio)} · ${fmt(s.casual)} 次`, { 'text-anchor': 'start', fill: COLORS.violet, 'font-size': 12 });
    text(svg, W - 20, 141, `注册用户 ${pct(1 - ratio)} · ${fmt(s.registered)} 次`, { 'text-anchor': 'end', fill: COLORS.mint, 'font-size': 12 });
    text(svg, x, 169, '占比 = 类别需求合计 / (casual + registered)', { 'text-anchor': 'start' });
  }
  function scatterLayout(width, height) {
    const rows = state.rows, key = state.scatterKey, p = { left: 51, right: 20, top: 24, bottom: 42 };
    const xs = rows.map(r => r[key]), xMin = rows.length ? Math.min(0, ...xs) : 0, xMax = rows.length ? Math.max(1, ...xs) : 1;
    const max = rows.reduce((v, r) => Math.max(v, r[state.filters.category]), 0), yMax = max > 0 ? max * 1.08 : 1;
    const x = value => p.left + (value - xMin) / (xMax - xMin) * (width - p.left - p.right);
    const y = value => height - p.bottom - value / yMax * (height - p.top - p.bottom);
    return { p, xMin, xMax, yMax, x, y, width, height };
  }
  function pointDescription(row) {
    return `${row.dteday} ${hour(row.hr)} · instant=${row.instant}\n${C.CATEGORIES[state.filters.category]}需求 ${row[state.filters.category]} 次；casual=${row.casual}，registered=${row.registered}，cnt=${row.cnt}\n${row.workingday ? '工作日' : '非工作日'} · ${C.WEEKDAYS[row.weekday]} · 天气编码 ${row.weathersit} · season 编码 ${row.season}\ntemp=${row.temp}，hum=${row.hum}（归一化）`;
  }
  function renderScatter() {
    const key = state.scatterKey, r = C.correlation(state.rows, key, state.filters.category);
    $('scatter-correlation').textContent = 'Pearson r = ' + (r === null ? '不可定义' : fmt(r, 3));
    $('scatter-caption').textContent = `当前 n=${fmt(state.rows.length)}，全部记录绘制，无随机抽样。横轴 ${key} 为原始归一化值；纵轴为${C.CATEGORIES[state.filters.category]}小时需求。颜色：工作日绿 / 非工作日紫。相关不等于因果。`;
    if (state.selectedPoint && !state.rows.includes(state.selectedPoint)) state.selectedPoint = null;
    if (state.hoverPoint && !state.rows.includes(state.hoverPoint)) state.hoverPoint = null;
    $('scatter-tooltip').hidden = true;
    if (!state.selectedPoint) $('point-detail').textContent = '悬停查看；点击点选仅高亮该记录，不改变样本集合。键盘 ←/→ 浏览，Enter 点选，Esc 清除。';
    drawScatter();
  }
  function drawScatter() {
    const canvas = $('scatter-canvas'), rect = canvas.getBoundingClientRect(), w = Math.max(220, rect.width), h = Math.max(180, rect.height), ratio = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) { $('point-detail').textContent = '浏览器不支持 Canvas；其他 SVG 图仍可使用。'; return; }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, w, h);
    const l = scatterLayout(w, h); state.scatterFrame = l; state.scatterPoints = [];
    ctx.font = '10px Segoe UI,Microsoft YaHei,sans-serif'; ctx.fillStyle = COLORS.muted;
    if (!state.rows.length) { ctx.textAlign = 'center'; ctx.fillText('没有散点样本，不生成零值点', w / 2, h / 2); return; }
    for (let i = 0; i <= 4; i++) {
      const value = l.yMax * i / 4, py = l.y(value);
      ctx.strokeStyle = COLORS.grid; ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.moveTo(l.p.left, py); ctx.lineTo(w - l.p.right, py); ctx.stroke(); ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.fillText(fmt(value), l.p.left - 8, py + 3);
      const xv = l.xMin + (l.xMax - l.xMin) * i / 4;
      ctx.textAlign = 'center'; ctx.fillText(fmt(xv, 2), l.x(xv), h - 22);
    }
    ctx.textAlign = 'left'; ctx.fillText('小时需求 / 次', l.p.left, 12);
    ctx.textAlign = 'right'; ctx.fillText(state.scatterKey + '（归一化）', w - l.p.right, h - 4);
    state.rows.forEach(row => {
      const x = l.x(row[state.scatterKey]), y = l.y(row[state.filters.category]);
      state.scatterPoints.push({ x, y, row }); ctx.beginPath(); ctx.fillStyle = row.workingday ? 'rgba(108,229,194,.24)' : 'rgba(179,164,255,.3)'; ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill();
    });
    [state.hoverPoint, state.selectedPoint].filter(Boolean).forEach(row => {
      const x = l.x(row[state.scatterKey]), y = l.y(row[state.filters.category]);
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = row === state.selectedPoint ? COLORS.gold : '#ffffff'; ctx.stroke();
    });
    if (state.selectedPoint) { $('point-detail').textContent = '已点选（不额外过滤）：' + pointDescription(state.selectedPoint).replace(/\n/g, ' · '); }
  }
  function nearestPoint(event) {
    const rect = $('scatter-canvas').getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    let best = null, distance = 144;
    state.scatterPoints.forEach(point => { const d = (point.x - x) ** 2 + (point.y - y) ** 2; if (d < distance) { distance = d; best = point; } });
    return best;
  }
  function scatterSvg() {
    if (!state.rows.length) return null;
    const W = 900, H = 350, svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, 'font-family': 'Segoe UI,Microsoft YaHei,Arial,sans-serif' });
    const l = scatterLayout(W, H);
    for (let i = 0; i <= 4; i++) {
      const value = l.yMax * i / 4;
      svg.append(svgEl('line', { x1: l.p.left, x2: W - l.p.right, y1: l.y(value), y2: l.y(value), stroke: COLORS.grid, 'stroke-dasharray': '3 5' }));
      text(svg, l.p.left - 8, l.y(value) + 4, fmt(value), { 'text-anchor': 'end' });
      const xv = l.xMin + (l.xMax - l.xMin) * i / 4; text(svg, l.x(xv), H - 22, fmt(xv, 2));
    }
    text(svg, l.p.left, 12, '小时需求 / 次', { 'text-anchor': 'start' }); text(svg, W - 20, H - 3, state.scatterKey + '（归一化）', { 'text-anchor': 'end' });
    state.rows.forEach(row => {
      const point = svgEl('circle', { cx: l.x(row[state.scatterKey]), cy: l.y(row[state.filters.category]), r: row === state.selectedPoint ? 5 : 2.5, fill: row.workingday ? COLORS.mint : COLORS.violet, 'fill-opacity': .28, stroke: row === state.selectedPoint ? COLORS.gold : 'none', 'stroke-width': 2 });
      point.append(svgEl('title', {}, pointDescription(row))); svg.append(point);
    });
    return { svg, width: W, height: H, label: '环境归一化值与小时需求散点 · 全部实际样本' };
  }
  function renderAnalysis() {
    if (!state.lastQuery) return;
    const result = C.analyze(state.lastQuery, state.rows, state.filters, state.prepared.audit, state.experiment); state.analysis = result;
    $('agent-steps').replaceChildren(...result.steps.map((step, index) => {
      const li = el('li'); li.append(el('strong', {}, ['Planner', 'Statistician', 'Verifier', 'Reporter'][index]), el('span', {}, step.split('：').slice(1).join('：'))); return li;
    }));
    const output = $('analysis-output'); output.classList.toggle('rejected', !result.ok);
    const evidence = el('div', { className: 'evidence-grid' });
    result.evidence.forEach(item => { const box = el('div', { className: 'evidence-item' }, item.label); box.append(el('strong', {}, typeof item.value === 'number' ? fmt(item.value, Number.isInteger(item.value) ? 0 : 3) : item.value === null ? '不可定义' : String(item.value))); evidence.append(box); });
    output.replaceChildren(el('h3', {}, result.title), el('p', { className: 'chart-caption' }, `${result.intent === 'model' ? '模型证据来自全局冻结实验；以下筛选不应用于实验。' : '当前真实记录统计：'}${filterDescription()}；小时样本 n=${fmt(state.rows.length)}。来源：${state.prepared.source.name || '未提供'}。`), evidence, el('div', { className: 'analysis-report' }, result.report), el('p', { className: 'analysis-warning' }, result.warning));
  }
  function renderModels() {
    const metrics = C.modelMetrics(state.experiment), errors = C.errorSeries(state.experiment);
    if (!metrics.length) {
      const box = el('div', { className: 'chart-empty' }); box.append(el('strong', {}, '实验未就绪'), el('span', {}, state.experiment ? '实验存在，但 metrics 中没有可识别的 MAE / RMSE / R2 / WAPE / MAPE / MSE 指标。原始元信息见下方。' : '等待可选 experiment.js 提供 window.BIKE_EXPERIMENT；不推测或伪造结果。')); $('model-content').replaceChildren(box);
    } else {
      const keys = [...new Set(metrics.flatMap(m => Object.keys(m.values)))], scroll = el('div', { className: 'table-scroll' }), table = el('table');
      table.append(el('caption', {}, '全局冻结指标 · MAE/RMSE 单位：次/小时记录；WAPE=Σ|误差|/Σ|实际|，保留比例，不换算百分比。null 显示为 —。'));
      const head = el('thead'), header = el('tr'); ['模型', '使用范围', '实验划分', '实验 n', ...keys].forEach(k => header.append(el('th', { scope: 'col' }, k))); head.append(header);
      const body = el('tbody'); metrics.forEach(m => { const tr = el('tr'); tr.append(el('th', { scope: 'row' }, m.name), el('td', {}, m.scope), el('td', {}, m.split), el('td', {}, m.n === null ? '未注明' : fmt(m.n))); keys.forEach(k => tr.append(el('td', {}, Object.hasOwnProperty.call(m.values, k) ? fmt(m.values[k], 4) : '—'))); body.append(tr); });
      table.append(head, body); scroll.append(table);
      const split = state.experiment.split;
      const summary = el('p', { className: 'chart-caption' }, split && typeof split === 'object' ? '真实时间划分：' + ['train', 'val', 'test'].filter(k => split[k]).map(k => `${k} ${split[k].requestedStart}–${split[k].requestedEnd}，n=${fmt(split[k].n)}`).join('；') + '。验证只选参，模型与指标全局冻结；主模型与回顾性实测天气模型不得混淆。' : '实验划分与可用特征范围以原始元信息为准。');
      $('model-content').replaceChildren(summary, scroll);
    }
    const metadata = state.experiment ? Object.fromEntries(Object.entries(state.experiment).filter(([k]) => !['metrics', 'errors', 'errorSeries', 'error_series', 'predictions', 'residuals'].includes(k))) : null;
    $('experiment-audit').textContent = metadata ? JSON.stringify(metadata, null, 2) : '实验未就绪';
    const dailyErrors = errors.length > 0 && errors.every(e => e.granularity === 'day');
    $('error-caption').textContent = errors.length ? dailyErrors ? `全局冻结 ${fmt(errors.length)} 个测试日期；日聚合残差 = 当日已观测小时预测合计 − 实际合计（次/日聚合）。对应 ${fmt(errors.reduce((s, e) => s + (e.n || 0), 0))} 条真实测试小时记录；各日小时 n 见点提示。不是小时平均误差或 RMSE，n<24 不称完整24小时，缺失日期断线。` : `全局冻结 n=${fmt(errors.length)} 条合法误差记录。按“模型 × 日期”聚合有符号误差的算术均值；优先使用提供的 error/residual，否则使用 predicted − actual。此图不是 RMSE，缺失日期断线。` : '未提供可识别的逐条误差记录；不会从汇总指标反推或生成时间误差。支持 errors / predictions / residuals 等对象数组。';
    if (!errors.length) { delete state.charts.errors; empty('error-chart', '误差时间图未就绪', '需要真实 date/dteday 与 error，或 actual + predicted。'); return; }
    const grouped = new Map(); errors.forEach(e => { const key = e.model + '|' + e.date; if (!grouped.has(key)) grouped.set(key, { model: e.model, date: e.date, sum: 0, n: 0, hourlyN: 0 }); const g = grouped.get(key); g.sum += e.error; g.n++; g.hourlyN += e.n || 0; });
    const groups = [...grouped.values()].map(g => Object.assign(g, { mean: g.sum / g.n })).sort((a, b) => a.date.localeCompare(b.date));
    const names = [...new Set(groups.map(g => g.model))], W = 1040, H = 310 + Math.ceil(names.length / 3) * 18, svg = makeChart('error-chart', 'errors', dailyErrors ? '冻结主模型日聚合残差' : '冻结模型按日期有符号平均误差', W, H);
    const p = { left: 63, top: 27, right: 25, bottom: 70 + Math.ceil(names.length / 3) * 18 }, w = W - p.left - p.right, h = H - p.top - p.bottom;
    const maxAbs = Math.max(1, ...groups.map(g => Math.abs(g.mean))) * 1.12, minTime = Date.parse(groups[0].date + 'T00:00:00Z'), maxTime = Date.parse(groups[groups.length - 1].date + 'T00:00:00Z');
    const x = g => maxTime > minTime ? p.left + (Date.parse(g.date + 'T00:00:00Z') - minTime) / (maxTime - minTime) * w : p.left + w / 2;
    const y = v => p.top + (maxAbs - v) / (maxAbs * 2) * h;
    [-1, -.5, 0, .5, 1].forEach(k => { svg.append(svgEl('line', { x1: p.left, x2: W - p.right, y1: y(k * maxAbs), y2: y(k * maxAbs), stroke: k === 0 ? '#6a8496' : COLORS.grid, 'stroke-dasharray': k ? '3 5' : '' })); text(svg, p.left - 10, y(k * maxAbs) + 4, fmt(k * maxAbs, 1), { 'text-anchor': 'end' }); });
    const dates = [...new Set(groups.map(g => g.date))];
    [...new Set(Array.from({ length: Math.min(6, dates.length) }, (_, i) => Math.round(i * (dates.length - 1) / Math.max(1, Math.min(6, dates.length) - 1))))].forEach(i => text(svg, x({ date: dates[i] }), p.top + h + 22, dates[i]));
    const palette = [COLORS.mint, COLORS.violet, COLORS.gold, '#7bbaff', '#ff9d98', '#b9dd83'];
    names.forEach((name, i) => {
      const data = groups.filter(g => g.model === name), color = palette[i % palette.length];
      svg.append(svgEl('path', { d: pathFrom(data, x, y, 'mean', (p, n) => C.dateDistance(p.date, n.date) === 1), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-dasharray': i >= palette.length ? '6 3' : '' }));
      data.forEach(g => { const point = svgEl('circle', { cx: x(g), cy: y(g.mean), r: 2.8, fill: color }); point.append(svgEl('title', {}, `${g.model} ${g.date} · ${dailyErrors ? '日聚合残差' : '平均误差'} ${fmt(g.mean, 3)} · ${dailyErrors ? '实际小时 n=' + g.hourlyN : '误差记录 n=' + g.n}`)); svg.append(point); });
      text(svg, p.left + (i % 3) * (w / 3), p.top + h + 50 + Math.floor(i / 3) * 18, name, { 'text-anchor': 'start', fill: color, 'font-size': 10 });
    });
    text(svg, p.left, 13, dailyErrors ? '日聚合残差（次/日聚合，非小时均值）' : '有符号误差均值（实验原始单位）', { 'text-anchor': 'start', fill: COLORS.ink });
  }
  function pair(dl, key, value, link = false) {
    const row = el('div', { className: 'stat-pair' }), dd = el('dd');
    if (link && typeof value === 'string' && /^https?:\/\//i.test(value)) {
      try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); dd.append(el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, value)); }
      catch (_) { dd.textContent = value; }
    } else dd.textContent = value === undefined || value === null || value === '' ? '未提供' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    row.append(el('dt', {}, key), dd); dl.append(row);
  }
  function renderQuality(full = false) {
    const audit = state.prepared.audit, source = state.prepared.source;
    if (full) {
      $('quality-stats').replaceChildren();
      const items = [
        ['hour 原始 / 可用记录', `${fmt(audit.hour.rawRows)} / ${fmt(audit.hour.acceptedRows)}`], ['拒绝行 / 必需空单元格', `${fmt(audit.hour.rejectedRows)} / ${fmt(audit.hour.missingCells)}`], ['cnt 恒等式违例（原表）', fmt(audit.hour.identityFailures)], ['重复小时槽（保留）', fmt(audit.hour.duplicateRows)], ['归一化越界行（保留）', fmt(audit.hour.normalizedOutOfRange)], ['观测日 / 覆盖日', `${fmt(audit.observedDates)} / ${fmt(audit.calendarDays)}`], ['未记录小时槽', fmt(audit.missingHourlySlots)], ['day 原始 / 可用记录', audit.day.unavailable ? 'day 表未提供' : `${fmt(audit.day.rawRows)} / ${fmt(audit.day.acceptedRows)}`], ['day 恒等式 / 重复 / 拒绝', audit.day.unavailable ? '未提供' : `${fmt(audit.day.identityFailures)} / ${fmt(audit.day.duplicateRows)} / ${fmt(audit.day.rejectedRows)}`], ['小时合计 ≠ day.cnt', `${fmt(audit.dailyMismatches)} / ${fmt(audit.overlappingDays)} 个重叠日`], ['拒绝行号示例（hour）', audit.hour.rejectedExamples.join(', ') || '无']
      ]; items.forEach(([k, v]) => pair($('quality-stats'), k, v));
      $('source-info').replaceChildren();
      [['名称', source.name], ['DOI', source.doi], ['原始来源 URL', source.url, true], ['授权 / 许可', source.license], ['数据期间', source.period], ['来源说明', source.note], ['实际记录覆盖', state.prepared.extent.join(' → ')], ['season 编码', [...new Set(state.prepared.hours.map(r => r.season))].sort((a, b) => a - b).join('、') || '无记录']].forEach(([k, v, link]) => pair($('source-info'), k, v, link));
    }
    const s = C.summarize(state.rows, state.filters.category);
    $('filtered-quality').textContent = `当前筛选 n=${fmt(s.n)}，cnt = casual + registered 的违例 ${fmt(s.identityFailures)} 条。${audit.note} 非法日期、非法需求/时段等行不参与图表；恒等式违例与归一化越界行保留并显式报告。`;
  }
  function render() {
    state.rows = C.filterRows(state.prepared.hours, state.filters); state.charts = {};
    syncControls(); renderKpis(); renderDaily(); renderHourly(); renderHeatmap(); renderScatter(); renderWeather(); renderComposition(); renderQuality(); renderAnalysis();
    // 模型图只读取冻结实验，其引用不由筛选更新。重新挂入导出注册表即可。
    const errorSvg = $('error-chart').querySelector('svg');
    if (errorSvg) { const box = errorSvg.viewBox.baseVal; state.charts.errors = { svg: errorSvg, width: box.width, height: box.height, label: errorSvg.getAttribute('aria-label') }; }
  }
  function reloadData() {
    let error = '';
    try { state.prepared = C.prepare(window.BIKE_DATA); state.ready = true; }
    catch (e) { error = e.message; state.ready = false; state.prepared = C.prepare({ hour: { columns: C.HOUR_COLUMNS, rows: [] } }); }
    try { state.experiment = window.BIKE_EXPERIMENT ? JSON.parse(JSON.stringify(window.BIKE_EXPERIMENT)) : null; }
    catch (_) { state.experiment = null; }
    state.filters = C.sanitizeFilters({}, state.prepared.extent); state.selectedPoint = null; state.hoverPoint = null;
    $('load-status').textContent = state.ready ? `本地数据已就绪 · ${fmt(state.prepared.hours.length)} 条小时记录` : '本地数据未就绪';
    $('data-notice').hidden = state.ready;
    $('data-notice').textContent = error ? error + ' 将 dataset.js 放在同一目录并刷新；不会使用模拟数据填补。可选 experiment.js 缺失不影响需求分析。' : '';
    render(); renderModels(); renderQuality(true);
  }
  function download(name, content, type) {
    try {
      const blob = new Blob([content], { type }), url = URL.createObjectURL(blob), a = el('a', { href: url, download: name });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000); toast('已请求下载：' + name);
    } catch (_) { toast('此浏览器无法下载文件，请检查浏览器设置。'); }
  }
  function exportChart(key) {
    const chart = key === 'scatter' ? scatterSvg() : state.charts[key];
    if (!chart) { toast('此图没有可导出的真实记录。'); return; }
    const clone = chart.svg.cloneNode(true), W = chart.width, H = chart.height;
    const output = svgEl('svg', { xmlns: NS, viewBox: `0 0 ${W} ${H + 166}`, width: W, height: H + 166, 'font-family': 'Segoe UI,Microsoft YaHei,Arial,sans-serif' });
    output.append(svgEl('rect', { width: W, height: H + 166, fill: COLORS.bg }));
    text(output, 22, 30, 'BikeScope / ' + chart.label, { 'text-anchor': 'start', 'font-size': 17, fill: COLORS.ink });
    const group = svgEl('g', { transform: 'translate(0 52)' });
    [...clone.children].forEach(node => { if (node.tagName.toLowerCase() !== 'title') group.append(node); }); output.append(group);
    const frozen = key === 'errors';
    text(output, 22, H + 81, frozen ? '全局冻结实验；不受当前筛选影响。' : filterDescription(), { 'text-anchor': 'start', 'font-size': 10 });
    const captions = { daily: 'daily-caption', hourly: 'hourly-caption', heatmap: 'heatmap-caption', scatter: 'scatter-caption', weather: 'weather-caption', composition: 'composition-caption', errors: 'error-caption' };
    output.append(svgEl('desc', {}, $(captions[key]).textContent + '\n' + (frozen ? '冻结实验，不重训。' : filterDescription())));
    const contextN = key === 'daily' ? contextRows({ start: '', end: '' }).length : key === 'heatmap' ? contextRows({ weekday: 'all', hourStart: 0, hourEnd: 23 }).length : key === 'weather' ? contextRows({ weather: 'all' }).length : frozen ? C.errorSeries(state.experiment).length : state.rows.length;
    text(output, 22, H + 103, frozen ? `冻结实验误差记录 n=${fmt(contextN)}` : `当前筛选小时记录 n=${fmt(state.rows.length)}；绘图上下文小时记录 n=${fmt(contextN)}（各组分母详见图形提示与 desc）`, { 'text-anchor': 'start', 'font-size': 10 });
    text(output, 22, H + 128, '统计关联不代表因果；缺失时段不补零。上下文条件详见 SVG desc。', { 'text-anchor': 'start', 'font-size': 10, fill: COLORS.gold });
    text(output, 22, H + 150, '来源：' + String(state.prepared.source.name || '未提供'), { 'text-anchor': 'start', 'font-size': 9 });
    download(`BikeScope-${key}.svg`, new XMLSerializer().serializeToString(output), 'image/svg+xml;charset=utf-8');
  }
  function exportJSON() {
    if (!state.ready) { toast('数据未就绪，未导出伪造样本。'); return; }
    const columns = C.HOUR_COLUMNS;
    const payload = { application: 'BikeScope', source: state.prepared.source, filters: state.filters,
      sample: C.summarize(state.rows, state.filters.category), hour: { columns, rows: state.rows.map(row => columns.map(c => row[c])) },
      dailyAggregate: C.group(state.rows, ['dteday'], state.filters.category).map(d => ({ date: d.dteday, demandSum: d.sum, n: d.n })),
      audit: state.prepared.audit, note: '仅筛选 hour 记录；day 未混入。需求口径影响聚合值，原始 casual/registered/cnt 均保留。统计关联非因果；不补零，不重训。' };
    download('BikeScope-filtered.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }
  function exportReport() {
    if (!state.lastQuery) { state.lastQuery = '分析当前高峰'; $('analysis-query').value = state.lastQuery; renderAnalysis(); }
    const r = state.analysis, s = C.summarize(state.rows, state.filters.category);
    const report = ['BikeScope 离线分析报告', '实现：白名单规则智能体 + 本地统计工具；不是联网 LLM。', '来源：' + JSON.stringify(state.prepared.source), '筛选：' + filterDescription(), `样本：n=${s.n} 条小时记录，${s.days} 个观测日`, '输入：' + state.lastQuery, '', '工具流程', ...r.steps, '', r.title, ...r.evidence.map(e => `${e.label}：${e.value === null ? '不可定义' : e.value}`), '', r.report, '', r.warning, '', '全量审计（不受筛选影响）', JSON.stringify(state.prepared.audit, null, 2), '', '模型指标（全局冻结；不随筛选重训）', JSON.stringify(C.modelMetrics(state.experiment), null, 2), '没有模拟实测性能或用户实验。'];
    download('BikeScope-analysis.txt', '\ufeff' + report.join('\n'), 'text/plain;charset=utf-8');
  }
  const STORAGE_KEY = 'bikescope.bookmarks.v1';
  function loadBookmarks() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      state.bookmarks = Array.isArray(saved) ? saved.filter(b => b && typeof b.id === 'string' && typeof b.name === 'string' && b.filters && typeof b.filters === 'object').slice(0, 20) : [];
    } catch (_) { state.bookmarks = []; }
    renderBookmarks();
  }
  function renderBookmarks(selected = '') {
    $('bookmark-select').replaceChildren(el('option', { value: '' }, '选择已保存的筛选…'), ...state.bookmarks.map(b => el('option', { value: b.id }, b.name)));
    $('bookmark-select').value = selected;
  }
  function persistBookmarks(next, selected = '') {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); state.bookmarks = next; renderBookmarks(selected); return true; }
    catch (_) { toast('浏览器拒绝本地存储，书签未保存。可下载 JSON 留存筛选。'); return false; }
  }
  function saveBookmark() {
    if (!state.ready) { toast('等待数据就绪后再保存筛选书签。'); return; }
    if (state.bookmarks.length >= 20) { toast('最多保存 20 个书签，请先删除不需要的书签。'); return; }
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + state.bookmarks.length;
    const item = { id, name: filterDescription(), filters: Object.assign({}, state.filters) };
    if (persistBookmarks([...state.bookmarks, item], id)) toast('筛选书签已保存到本地浏览器。');
  }
  function wireEvents() {
    $('filters').addEventListener('submit', e => e.preventDefault());
    $('filters').addEventListener('change', () => {
      if (!$('date-start').validity.valid || !$('date-end').validity.valid) { toast('日期超出记录范围或无效，请修正后再应用。'); return; }
      const f = Object.fromEntries(new FormData($('filters')).entries());
      if (f.start && f.end && f.start > f.end) toast('日期起止反向，已交换为有效区间。');
      patchFilters(f);
    });
    ['hour-start', 'hour-end'].forEach(id => $(id).addEventListener('input', () => { const a = Number($('hour-start').value), b = Number($('hour-end').value); $('hour-label').textContent = `${String(Math.min(a, b)).padStart(2, '0')}–${String(Math.max(a, b)).padStart(2, '0')} 时（松开后应用）`; }));
    $('reset').addEventListener('click', () => { state.filters = C.sanitizeFilters({}, state.prepared.extent); state.selectedPoint = state.hoverPoint = null; render(); toast('全部筛选已重置'); });
    $('json-export').addEventListener('click', exportJSON);
    $('report-export').addEventListener('click', exportReport);
    document.querySelectorAll('[data-export]').forEach(b => b.addEventListener('click', () => exportChart(b.dataset.export)));
    document.querySelectorAll('[data-category]').forEach(b => b.addEventListener('click', () => patchFilters({ category: b.dataset.category })));
    $('analysis-form').addEventListener('submit', e => { e.preventDefault(); state.lastQuery = $('analysis-query').value; if (!state.lastQuery.trim()) state.lastQuery = ' '; renderAnalysis(); });
    document.querySelectorAll('[data-query]').forEach(b => b.addEventListener('click', () => { state.lastQuery = b.dataset.query; $('analysis-query').value = state.lastQuery; renderAnalysis(); }));
    $('scatter-x').addEventListener('change', () => { state.scatterKey = $('scatter-x').value; state.hoverPoint = null; renderScatter(); });
    let pending = false, latestEvent = null;
    $('scatter-canvas').addEventListener('pointermove', e => {
      latestEvent = e; if (pending) return; pending = true;
      requestAnimationFrame(() => {
        pending = false; const point = nearestPoint(latestEvent); state.hoverPoint = point ? point.row : null;
        drawScatter(); const tip = $('scatter-tooltip'); tip.hidden = !point;
        if (point) { const rect = $('scatter-canvas').getBoundingClientRect(); tip.textContent = pointDescription(point.row); tip.style.left = Math.max(0, Math.min(rect.width - Math.min(240, rect.width), point.x + 12)) + 'px'; tip.style.top = Math.max(0, Math.min(rect.height - 115, point.y - 30)) + 'px'; }
      });
    });
    $('scatter-canvas').addEventListener('pointerleave', () => { state.hoverPoint = null; $('scatter-tooltip').hidden = true; drawScatter(); });
    let pointerCandidate;
    $('scatter-canvas').addEventListener('pointerdown', e => {
      // PointerEvent 保留亚像素坐标；MouseEvent click 可能取整，在密集点云中会命中邻点。
      if (e.button === 0) pointerCandidate = nearestPoint(e)?.row || null;
    });
    $('scatter-canvas').addEventListener('pointercancel', () => { pointerCandidate = undefined; });
    $('scatter-canvas').addEventListener('mousedown', e => {
      if (e.button === 0) { e.preventDefault(); $('scatter-canvas').focus({ preventScroll: true }); }
    });
    $('scatter-canvas').addEventListener('click', e => {
      state.selectedPoint = pointerCandidate === undefined ? nearestPoint(e)?.row || null : pointerCandidate;
      pointerCandidate = undefined; $('scatter-canvas').focus({ preventScroll: true });
      if (!state.selectedPoint) $('point-detail').textContent = '已取消点选。点选不改变筛选集合。'; drawScatter();
    });
    let keyboardIndex = -1;
    $('scatter-canvas').addEventListener('keydown', e => {
      if (!state.rows.length) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault(); const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 1;
        keyboardIndex = e.key === 'Home' ? 0 : e.key === 'End' ? state.rows.length - 1 : Math.max(0, Math.min(state.rows.length - 1, keyboardIndex + step));
        state.hoverPoint = state.rows[keyboardIndex]; $('point-detail').textContent = `键盘浏览 ${keyboardIndex + 1}/${state.rows.length}：` + pointDescription(state.hoverPoint).replace(/\n/g, ' · '); drawScatter();
      } else if (e.key === 'Enter') { e.preventDefault(); if (state.hoverPoint) { state.selectedPoint = state.hoverPoint; drawScatter(); } }
      else if (e.key === 'Escape') { state.selectedPoint = state.hoverPoint = null; $('point-detail').textContent = '已清除散点高亮。'; drawScatter(); }
    });
    $('bookmark-save').addEventListener('click', saveBookmark);
    $('bookmark-select').addEventListener('change', () => { const b = state.bookmarks.find(item => item.id === $('bookmark-select').value); if (b) { patchFilters(b.filters, '已恢复本地筛选书签'); } });
    $('bookmark-delete').addEventListener('click', () => { const id = $('bookmark-select').value; if (!id) { toast('请先选择要删除的书签。'); return; } if (persistBookmarks(state.bookmarks.filter(b => b.id !== id))) toast('选中书签已删除。'); });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { drawScatter(); }).observe($('scatter-canvas').parentElement);
    else window.addEventListener('resize', drawScatter);
    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(entries => { entries.forEach(entry => { if (entry.isIntersecting) { document.querySelectorAll('.rail-link').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + entry.target.id)); } }); }, { rootMargin: '-10% 0px -60% 0px' });
      ['overview', 'patterns', 'relations', 'intelligence', 'models', 'quality'].forEach(id => observer.observe($(id)));
    }
    window.addEventListener('bikescope:data-ready', reloadData);
  }
  wireEvents(); loadBookmarks(); reloadData();
  // 自动化与主项目可显式刷新稍后生成的数据；不接受代码执行或外部网络指令。
  window.BikeScope = Object.freeze({ reloadData, getState: () => ({ filters: Object.assign({}, state.filters), sample: C.summarize(state.rows, state.filters.category), ready: state.ready }), analyze: query => C.analyze(query, state.rows, state.filters, state.prepared.audit, state.experiment) });
})();
