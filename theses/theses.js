import {
  bins, binLabel, shortDept, parseTerms, parseRows, totals, counts, rates, examples, peak, niceTicks,
  fmtRate, encodeState, decodeState, VIEW, fitLabels, relative, PEAK_TICKS,
  windowStart, yearStep, windowMax, peakNote, whereUsed, axisBins, WHERE_MIN,
} from './thesis-logic.js';

const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
// Drawn at the container's own pixel width (1 SVG unit = 1 CSS px), as on the Daily page.
let W = 720, H = 320;
const M = { l: 44, r: 96, t: 12, b: 28 };
// A label's width in its own font (.lab is 600 12px in the page's UI face), for fitLabels.
let ctx2d;
const measureLabel = (t) => {
  ctx2d ??= document.createElement('canvas').getContext('2d');
  ctx2d.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  return ctx2d.measureText(t).width;
};

let META = null, ROWS = [], BINS = [];
let dept = -1;            // index into META.depts, -1 for every department
let TOT = [];             // titles per bin for the current department
let current = [];         // [{term, slot, counts, rates}]
let scale = 'rate';       // 'rate' (titles per 1,000) or 'peak' (each line as % of its own peak)
let from = null;          // the year window's start (FROMS), null = every year
let unpin = () => {};

const el = (tag, attrs = {}, text) => {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
};

function setStatus(msg, err = false) {
  const s = $('status');
  s.textContent = msg;
  s.classList.toggle('err', err);
}

function show(terms, { push = true } = {}) {
  $('q').value = terms.join(', ');
  for (const b of document.querySelectorAll('#presets button')) {
    b.setAttribute('aria-pressed', String(b.dataset.terms === terms.join(',')));
  }
  if (push) history.replaceState(null, '', location.pathname + encodeState(terms, dept >= 0 ? META.depts[dept] : '', scale, from));
  TOT = totals(ROWS, BINS, dept);
  current = terms.map((term, slot) => {
    const cs = counts(ROWS, BINS, term, dept);
    return { term, slot, counts: cs, rates: rates(cs, TOT) };
  });
  draw();
  if (!terms.length) { setStatus('Type a word to chart it.'); return; }
  const none = current.filter((s) => s.counts.every((c) => !c)).map((s) => `“${s.term}”`);
  const where = dept >= 0 ? ` in ${shortDept(META.depts[dept])}` : '';
  setStatus(none.length ? `${none.join(', ')}: in no thesis title${where}.` : '');
}

function draw() {
  const box = $('chart');
  box.replaceChildren();
  const legend = $('legend');
  legend.replaceChildren();
  W = Math.max(300, Math.min(900, box.clientWidth || 720));
  const narrow = W < 520;
  H = narrow ? 250 : 320;
  // The right margin fits the end-of-line labels; on a phone it takes a third of the chart at most.
  const peakMode = scale === 'peak';
  const vals = new Map(current.map((s) => [s, peakMode ? relative(s.rates) : s.rates]));
  const labelled = current.filter((s) => vals.get(s)[s.rates.length - 1] != null);
  const fit = fitLabels(labelled.map((s) => s.term), measureLabel, { max: narrow ? Math.round(W / 3) : 150 });
  M.r = fit.margin;
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const i0 = windowStart(BINS, from);
  const max = windowMax(current.map((s) => vals.get(s)), i0);
  const ticks = peakMode ? PEAK_TICKS : niceTicks(max);
  const top = ticks[ticks.length - 1];
  const x = (i) => M.l + (iw * (i - i0)) / (BINS.length - 1 - i0);
  const y = (r) => M.t + ih - (ih * r) / top;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': current.length
      ? `Line chart, ${peakMode ? 'each word as a percent of its own peak in ' : ''}thesis titles per 1,000 containing ${current.map((s) => s.term).join(', ')}, ${BINS[i0].y0} to ${BINS.at(-1).y1}`
      : 'Empty chart' });

  const ax = el('g', { class: 'ax' });
  for (const t of ticks) {
    ax.append(el('line', { x1: M.l, x2: W - M.r, y1: y(t), y2: y(t), class: t === 0 ? 'base' : '' }));
    ax.append(el('text', { x: M.l - 6, y: y(t) + 4, 'text-anchor': 'end' }, peakMode ? `${t}%` : fmtRate(t)));
  }
  const every = yearStep(BINS.at(-1).y1 - BINS[i0].y0, narrow);
  for (const i of axisBins(BINS, i0, every)) {
    ax.append(el('text', { x: x(i), y: H - 8, 'text-anchor': 'middle' }, String(BINS[i].y0 - (BINS[i].y0 % 5))));
  }
  svg.append(ax);

  const labels = [];
  for (const s of current) {
    const c = COLORS[s.slot];
    const v = vals.get(s);
    let d = '', pen = false;
    v.forEach((r, i) => {
      if (i < i0) return;
      if (r == null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(r).toFixed(1)}`;
      pen = true;
    });
    svg.append(el('path', { d, class: 'ln', stroke: c }));
    const last = s.rates.length - 1;
    if (v[last] != null) labels.push({ s, y: y(v[last]) });
    const li = document.createElement('li');
    li.innerHTML = '<span class="sw"></span><span></span><span class="peak"></span>';
    li.children[0].style.background = c;
    li.children[1].textContent = s.term;
    li.children[2].textContent = peakNote(s.rates, s.counts, BINS);
    legend.append(li);
  }
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 14);
  const over = labels.length ? labels[labels.length - 1].y - (H - M.b) : 0;
  if (over > 0) for (const l of labels) l.y -= over;
  for (const l of labels) {
    svg.append(el('text', { x: W - M.r + 8, y: l.y + 4, class: 'lab' }, fit.texts[labelled.indexOf(l.s)]));
  }

  const cross = el('line', { class: 'cross', y1: M.t, y2: M.t + ih, x1: -10, x2: -10, visibility: 'hidden' });
  svg.append(cross);
  const dots = el('g');
  svg.append(dots);
  const hit = el('g', { fill: 'transparent' });
  const step = iw / (BINS.length - 1 - i0);
  BINS.forEach((b, i) => i >= i0 && hit.append(el('rect', { x: x(i) - step / 2, y: M.t, width: step, height: ih + M.b, 'data-i': i })));
  svg.append(hit);
  box.append(svg);

  const tip = document.createElement('div');
  tip.className = 'tip';
  box.append(tip);
  let pinned = -1;
  const focus = (i) => {
    if (i < 0 || !current.length) { cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); tip.classList.remove('on'); return; }
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    dots.replaceChildren(...current.filter((s) => vals.get(s)[i] != null)
      .map((s) => el('circle', { cx: x(i), cy: y(vals.get(s)[i]), r: 4.5, class: 'dot', fill: COLORS[s.slot] })));
    const b = BINS[i];
    tip.innerHTML = `<h3></h3><table></table>` +
      `<div style="font-size:11px;color:var(--ink-3);margin-top:4px"></div><div class="ex"></div>`;
    tip.querySelector('h3').textContent = `${b.y0}–${b.y1}`;
    tip.children[2].textContent = `${TOT[i].toLocaleString('en-US')} theses that period${dept >= 0 ? ' in this department' : ''}`;
    const tb = tip.querySelector('table');
    const sorted = [...current].sort((a, c) => (c.rates[i] ?? -1) - (a.rates[i] ?? -1));
    for (const s of sorted) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td><span class="sw"></span></td><td class="v"></td>';
      tr.querySelector('.sw').style.background = COLORS[s.slot];
      tr.children[0].append(s.term);
      const pct = peakMode && vals.get(s)[i] != null ? ` · ${Math.round(vals.get(s)[i])}% of peak` : '';
      tr.children[1].textContent = `${fmtRate(s.rates[i])}  (${s.counts[i].toLocaleString('en-US')})${pct}`;
      tb.append(tr);
    }
    const ex = tip.querySelector('.ex');
    if (pinned !== i) { ex.textContent = current.some((s) => s.counts[i] > 0) ? 'Click to read the titles.' : ''; }
    else {
      for (const s of sorted) {
        const list = examples(ROWS, BINS, i, s.term, dept, 3);
        if (!list.length) continue;
        const ul = document.createElement('ul');
        ul.style.listStyle = 'none';
        ul.style.padding = '0';
        for (const r of list) {
          const li = document.createElement('li');
          const a = document.createElement('a');
          a.href = VIEW + encodeURIComponent(r.id); a.target = '_blank'; a.rel = 'noopener';
          a.textContent = `${r.title} (${r.year})`;
          a.style.borderLeft = `3px solid ${COLORS[s.slot]}`;
          a.style.paddingLeft = '6px';
          li.append(a); ul.append(li);
        }
        ex.append(ul);
      }
    }
    const rect = box.getBoundingClientRect();
    const px = (x(i) / W) * rect.width;
    tip.classList.add('on');
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(0, Math.min(rect.width - tw, px + (px > rect.width / 2 ? -tw - 12 : 12)))}px`;
    tip.style.top = '8px';
  };
  hit.addEventListener('pointermove', (e) => { if (pinned < 0 && e.pointerType === 'mouse') focus(+e.target.dataset.i); });
  hit.addEventListener('pointerleave', (e) => { if (pinned < 0 && e.pointerType === 'mouse') focus(-1); });
  hit.addEventListener('click', (e) => {
    const i = +e.target.dataset.i;
    pinned = pinned === i ? -1 : i;
    focus(pinned < 0 ? i : pinned);
  });
  unpin = () => { pinned = -1; focus(-1); };

  drawWhere(i0);
  drawTable();
}

// "Where it is used most": the departments whose titles use each word most, in the
// chart's year window. Tapping one charts that department alone, so in a department
// view there is nothing to rank and the box is empty.
function drawWhere(i0) {
  const box = $('whereBox');
  if (dept >= 0 || !current.length) { box.replaceChildren(); return; }
  const rows = [];
  for (const s of current) {
    const ds = whereUsed(ROWS, BINS, s.term, i0);
    if (!ds.length) continue;
    const p = document.createElement('p');
    const sw = document.createElement('span');
    sw.className = 'sw'; sw.style.background = COLORS[s.slot];
    const b = document.createElement('b');
    b.textContent = s.term;
    p.append(sw, b, ': ');
    for (const d of ds) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.dataset.d = String(d.dept);
      btn.title = `Chart ${shortDept(META.depts[d.dept])} only`;
      btn.textContent = `${shortDept(META.depts[d.dept])} ${d.n.toLocaleString('en-US')}`;
      btn.addEventListener('click', () => pickDept(d.dept));
      p.append(btn, ' ');
    }
    rows.push(p);
  }
  if (!rows.length) { box.replaceChildren(); return; }
  const h = document.createElement('h3');
  h.textContent = `Where ${current.length > 1 ? 'they are' : 'it is'} used most${i0 > 0 ? `, since ${BINS[i0].y0}` : ''}`;
  const note = document.createElement('p');
  note.className = 'wnote';
  note.textContent = `Titles using the word in each department, as SearchWorks records it (so a department that was renamed appears under each name); fewer than ${WHERE_MIN} are left out. Tap one to chart it alone.`;
  box.replaceChildren(h, ...rows, note);
}

function pickDept(k) {
  const sel = $('dept');
  if (![...sel.options].some((o) => o.value === String(k))) {
    const o = document.createElement('option');
    o.value = String(k);
    o.textContent = `${shortDept(META.depts[k])} (${META.deptCounts[k].toLocaleString('en-US')})`;
    sel.append(o);
  }
  dept = k; sel.value = String(k);
  unpin();
  show(parseTerms($('q').value));
  sel.scrollIntoView({ block: 'nearest' });
}

function drawTable() {
  const t = $('table');
  if (!current.length) { t.replaceChildren(); return; }
  const tbl = document.createElement('table');
  const head = document.createElement('tr');
  head.innerHTML = '<th>Years</th><th>Theses</th>';
  for (const s of current) { const th = document.createElement('th'); th.textContent = `${s.term} / 1k`; head.append(th); }
  tbl.append(head);
  BINS.forEach((b, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${b.y0}–${b.y1}</td><td>${TOT[i].toLocaleString('en-US')}</td>`;
    for (const s of current) { const td = document.createElement('td'); td.textContent = fmtRate(s.rates[i]); tr.append(td); }
    tbl.append(tr);
  });
  t.replaceChildren(tbl);
}

async function main() {
  try {
    const [m, tsv] = await Promise.all([
      fetch('data/meta.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
      fetch('data/theses.tsv').then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }),
    ]);
    META = m;
    ROWS = parseRows(tsv).rows;
  } catch (e) {
    setStatus('Could not load the data. Try reloading.', true);
    return;
  }
  BINS = bins(META.chartFirst, META.last);
  $('early').textContent = `The ${META.before.toLocaleString('en-US')} theses from ${META.first}–${META.chartFirst - 1} are too few to chart.`;
  $('count').textContent = META.count.toLocaleString('en-US');
  $('built').textContent = META.built;
  const sel = $('dept');
  // no department pass yet: no filter, not an empty one (.row's display:flex beats [hidden])
  if (!META.depts.length) sel.parentNode.style.display = 'none';
  // Only departments with META.minDept+ theses are offered; a URL may still name a smaller
  // one, which then gets its own option rather than a select that shows something else.
  const menu = [...(META.menu || [])];
  const st0 = decodeState(location.search, META.depts, META.aliases);
  if (st0.dept >= 0 && !menu.includes(st0.dept)) menu.unshift(st0.dept);
  for (const k of menu) {
    const o = document.createElement('option');
    o.value = String(k);
    o.textContent = `${shortDept(META.depts[k])} (${META.deptCounts[k].toLocaleString('en-US')})`;
    sel.append(o);
  }
  const ul = $('presets');
  for (const p of META.presets) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = p.label; b.dataset.terms = p.terms.join(',');
    b.addEventListener('click', () => show(p.terms));
    li.append(b); ul.append(li);
  }
  const terms = () => parseTerms($('q').value);
  sel.addEventListener('change', () => { dept = +sel.value; show(terms()); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') unpin(); });
  $('form').addEventListener('submit', (e) => { e.preventDefault(); show(terms()); });
  let lastW = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; draw(); } });
  const st = decodeState(location.search, META.depts, META.aliases);
  const setScale = (v) => {
    scale = v;
    for (const b of document.querySelectorAll('#scaleBtns button')) b.setAttribute('aria-pressed', String(b.dataset.scale === scale));
    $('chartTitle').textContent = scale === 'peak'
      ? 'Each word as a percent of its own peak, in thesis titles per 1,000' : 'Thesis titles containing each word, per 1,000 titles';
  };
  setScale(st.scale);
  for (const b of document.querySelectorAll('#scaleBtns button')) {
    b.addEventListener('click', () => {
      setScale(b.dataset.scale);
      history.replaceState(null, '', location.pathname + encodeState(terms(), dept >= 0 ? META.depts[dept] : '', scale, from));
      unpin(); draw();
    });
  }
  // The year window, set the same way as the scale.
  const setFrom = (v) => {
    from = v;
    for (const b of document.querySelectorAll('#fromBtns button')) b.setAttribute('aria-pressed', String(b.dataset.from === String(from ?? '')));
  };
  setFrom(st.from);
  for (const b of document.querySelectorAll('#fromBtns button')) {
    b.addEventListener('click', () => {
      setFrom(b.dataset.from ? +b.dataset.from : null);
      history.replaceState(null, '', location.pathname + encodeState(terms(), dept >= 0 ? META.depts[dept] : '', scale, from));
      unpin(); draw();
    });
  }
  dept = st.dept;
  sel.value = String(dept);
  show(st.terms && st.terms.length ? st.terms : META.presets[0].terms, { push: !!st.terms });
}

main();
