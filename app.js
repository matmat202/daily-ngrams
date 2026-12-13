import {
  BINS, parseTerms, countUrl, archiveUrl, rates, niceTicks,
  fmtRate, encodeState, decodeState, decodeDropped, mapLimit, yearBins, yearRates,
  isWeb, scaled, webCounts, ocrNoisy, peakNote, tailPlan, applyTail, dayLabel, droppedTerms, fitLabels, ocrNote, isNoisyBin, noiseRatio,
  ignoredByIndex, plotted, relative, PEAK_TICKS, decodeScale,
  decodeFrom, windowStart, yearStep, windowMax, suggestFrom, SUGGEST_SHARE,
} from './ngram-logic.js';

const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
// Drawn at the container's own pixel width (1 SVG unit = 1 CSS px), so axis text stays
// 11px on a phone instead of being scaled down with a fixed viewBox.
let W = 720, H = 320;
const M = { l: 44, r: 96, t: 14, b: 28 };
// A label's width in its own font (.lab is 600 12px in the page's UI face), for fitLabels.
let ctx2d;
const measureLabel = (t) => {
  ctx2d ??= document.createElement('canvas').getContext('2d');
  ctx2d.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  return ctx2d.measureText(t).width;
};

let DATA = null;           // site/data/presets.json
let NOISE = null;          // site/data/ocr-noise.json; null = never measured, not 'clean'
// The run being drawn. Starts as the baked one; extendTail() moves its last bin to today.
let bins = BINS, totals = null, yearTotals = null;
const cache = new Map();   // term -> counts[]
const tailOf = new Map();  // term -> the last bin's end its counts were asked to
const pending = new Map(); // term -> its fetch in flight (.end = the end it asks to), so a redraw does not ask twice
const yearCache = new Map(); // `${term}|${bin index}|${bin end}` -> that bin's per-year counts[]
let shown = [];            // the terms last asked for, redrawn when the tail moves
let shownDropped = [];     // and the words that ask left out past four
let current = [];          // [{term, counts, rates}]
let runId = 0;
let scale = 'rate';       // 'rate' (per 10,000) or 'peak' (each line as % of its own peak)
let from = null;          // the year window's start (FROMS), null = every year
let unpin = () => {}; // set by draw(); Escape closes a pinned tooltip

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

async function fetchCount(term, b) {
  if (isWeb(b)) {
    if (!webCounts(term)) return null; // a phrase: WordPress would count its words apart
    const r = await fetch(countUrl(term, b));
    if (!r.ok) throw new Error(`stanforddaily.com answered ${r.status}`);
    const n = Number(r.headers.get('X-WP-Total'));
    if (!Number.isInteger(n) || n < 0) throw new Error('stanforddaily.com sent no count');
    return n;
  }
  const r = await fetch(countUrl(term, b));
  if (!r.ok) throw new Error(`archive search answered ${r.status}`);
  const j = await r.json();
  const n = j && j.hits && j.hits.found;
  if (!Number.isFinite(n)) throw new Error('archive search sent an unexpected reply');
  return n;
}

async function fetchCounts(term) {
  const end = bins.at(-1).end;
  if (cache.has(term) && tailOf.get(term) === end) return cache.get(term);
  const busy = pending.get(term);
  if (busy) {
    if (busy.end === end) return busy;
    await busy.catch(() => {}); // asked to the old end: let it land, then re-ask only the tail
    return fetchCounts(term);
  }
  const job = (async () => {
    if (!cache.has(term)) {
      const counts = await mapLimit(bins, 5, (b) => fetchCount(term, b));
      cache.set(term, counts); tailOf.set(term, end);
      return counts;
    }
    // Counted to an older end (the baked presets): only the open period is re-asked, one
    // request. If that fails the point is dropped, not left counted over the wrong days.
    const counts = cache.get(term).slice();
    try { counts[counts.length - 1] = await fetchCount(term, bins.at(-1)); }
    catch { counts[counts.length - 1] = null; return counts; }
    cache.set(term, counts); tailOf.set(term, end);
    return counts;
  })();
  job.end = end;
  pending.set(term, job);
  const clear = () => { if (pending.get(term) === job) pending.delete(term); };
  job.then(clear, clear);
  return job;
}

// The site's own calendar day: stanforddaily.com dates its posts in Pacific time.
const todayLA = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());

/* Move the open period's end from the build day to today: one request for this year's
 * total, then the shown words re-ask only that period. Any failure keeps the baked run. */
async function extendTail() {
  const plan = tailPlan(bins, todayLA());
  if (!plan) return;
  let got;
  try { got = await mapLimit(plan.years, 2, (y) => fetchCount(null, y)); } catch { return; }
  const t = applyTail(bins, totals, yearTotals, plan, got);
  if (!t) return;
  ({ bins, totals, yearTotals } = t);
  await show(shown, { push: false, quiet: true, dropped: shownDropped });
}

// Only a clicked (pinned) period asks for its years, never a hover: up to 5 requests per
// word, on intent, so a mouse sweeping the chart doesn't fire 125 at a student paper.
async function fetchYears(term, i) {
  const k = `${term}|${i}|${bins[i].end}`;
  if (!yearCache.has(k)) yearCache.set(k, mapLimit(yearBins(bins[i]), 5, (b) => fetchCount(term, b)));
  try { return await yearCache.get(k); }
  catch (e) { yearCache.delete(k); throw e; } // a failed fetch may be retried by the next click
}

async function drawYears(box, i, isCurrent) {
  const series = current.filter((s) => s.counts[i] > 0);
  if (!series.length) { box.textContent = ''; return; }
  box.textContent = isWeb(bins[i]) ? 'Asking stanforddaily.com for each year…' : 'Asking the archive for each year…';
  let got;
  try {
    got = await Promise.all(series.map(async (s) => ({ s, rates: yearRates(await fetchYears(s.term, i), bins[i], yearTotals, DATA.webScale) })));
  } catch (e) {
    if (isCurrent()) box.textContent = `Couldn't fetch the years (${e.message}).`;
    return;
  }
  if (!isCurrent()) return; // another period was pinned meanwhile
  const ys = yearBins(bins[i]);
  const tbl = document.createElement('table');
  tbl.className = 'yrs';
  tbl.setAttribute('aria-label', `Articles per 10,000, each year ${ys[0].y0} to ${ys.at(-1).y0}`);
  const max = got.map((g) => Math.max(...g.rates.filter((r) => r != null), 0));
  ys.forEach((y, k) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = String(y.y0);
    tr.append(th);
    got.forEach((g, j) => {
      const r = g.rates[k];
      const td = document.createElement('td');
      const bar = document.createElement('span');
      bar.className = 'bar';
      bar.style.background = COLORS[g.s.slot];
      bar.style.width = `${max[j] > 0 && r != null ? Math.max(2, (r / max[j]) * 100) : 0}%`;
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = fmtRate(r);
      if (r != null && r === max[j] && max[j] > 0) td.classList.add('top');
      td.append(bar, v);
      td.title = `${g.s.term}, ${y.y0}`;
      tr.append(td);
    });
    tbl.append(tr);
  });
  box.replaceChildren(tbl);
}

async function show(terms, { push = true, quiet = false, dropped = [] } = {}) {
  const id = ++runId;
  shown = terms;
  shownDropped = dropped; // a re-draw for the live tail must keep saying what was left out
  $('q').value = terms.join(', ');
  for (const b of document.querySelectorAll('#presets button')) {
    b.setAttribute('aria-pressed', String(b.dataset.terms === terms.join(',')));
  }
  if (push) history.replaceState(null, '', location.pathname + encodeState(terms, scale, from));
  if (!terms.length) { current = []; draw(); setStatus('Type a word to chart it.'); return; }
  const missing = terms.filter((t) => !cache.has(t));
  if (missing.length && !quiet) setStatus(`Asking the archive about ${missing.map((t) => `“${t}”`).join(', ')}…`);
  const out = [];
  const failed = [];
  await Promise.all(terms.map(async (t, i) => {
    try { out[i] = { term: t, counts: await fetchCounts(t) }; }
    catch (e) { failed.push(`“${t}” (${e.message})`); }
  }));
  if (id !== runId) return; // a newer search started while this one was in flight
  // A word the index does not keep reads as every article until 2014 and none after; not drawn.
  const ignored = out.filter((s) => s && ignoredByIndex(s.counts, totals, bins)).map((s) => `“${s.term}”`);
  current = out.map((s, i) => s && !ignoredByIndex(s.counts, totals, bins) &&
    { ...s, slot: i, rates: scaled(rates(s.counts, totals), bins, DATA.webScale) }).filter(Boolean);
  draw();
  if (failed.length) {
    setStatus(`Couldn't reach the archive's search for ${failed.join(', ')}. The examples above still work.`, true);
  } else {
    const none = current.filter((s) => s.counts.every((c) => !c)).map((s) => `“${s.term}”`);
    const phrases = current.filter((s) => !webCounts(s.term)).map((s) => `“${s.term}”`);
    const notes = [];
    if (ignored.length) notes.push(`${ignored.join(', ')}: too common to count. The archive's search skips such words and matches every article, so ${ignored.length > 1 ? 'they are' : 'it is'} not drawn.`);
    if (none.length) notes.push(`${none.join(', ')}: not found in any article.`);
    else if (phrases.length) notes.push(`${phrases.join(', ')}: phrases stop at 2014. The web site's search can't match a phrase, only its words.`);
    const noisy = current.filter((s) => ocrNoisy(s.term) && s.counts.some((c) => c)).map((s) => s.term);
    const note = ocrNote(noisy, NOISE, bins);
    if (note) notes.push(note);
    if (dropped.length) notes.push(`Four words at a time: left out ${dropped.map((t) => `“${t}”`).join(', ')}.`);
    setStatus(notes.join(' '));
  }
}

function setFrom(v) {
  from = v;
  for (const b of document.querySelectorAll('#fromBtns button')) b.setAttribute('aria-pressed', String(b.dataset.from === String(from ?? '')));
}
function chooseFrom(v) {
  setFrom(v);
  history.replaceState(null, '', location.pathname + encodeState(shown, scale, from));
  unpin(); draw();
}

/* A word that lives after `f` gets one tap to start the chart there (suggestFrom says when). */
function drawHint() {
  const p = $('hint');
  const f = suggestFrom(bins, current.map((s) => s.rates), from);
  p.hidden = f == null;
  if (f == null) { p.replaceChildren(); return; }
  const live = current.filter((s) => s.rates.some((r) => r > 0));
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = `Start at ${f}`;
  b.addEventListener('click', () => chooseFrom(f));
  p.replaceChildren(`Before ${f} ${live.length > 1 ? 'these words stay' : 'this word stays'} under ${Math.round(SUGGEST_SHARE * 100)}% of ${live.length > 1 ? 'their' : 'its'} peak. `, b);
}

function draw() {
  drawHint();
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
  const i0 = windowStart(bins, from);
  const max = windowMax(current.map((s) => vals.get(s)), i0);
  const ticks = peakMode ? PEAK_TICKS : niceTicks(max);
  const top = ticks[ticks.length - 1];
  const x = (i) => M.l + (iw * (i - i0)) / (bins.length - 1 - i0);
  const y = (r) => M.t + ih - (ih * r) / top;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': current.length
      ? `Line chart, ${peakMode ? "each word as a percent of its own peak in articles" : 'articles'} per 10,000 mentioning ${current.map((s) => s.term).join(', ')}, ${bins[i0].y0} to ${bins.at(-1).y1}`
      : 'Empty chart' });

  const ax = el('g', { class: 'ax' });
  for (const t of ticks) {
    ax.append(el('line', { x1: M.l, x2: W - M.r, y1: y(t), y2: y(t), class: t === 0 ? 'base' : '' }));
    ax.append(el('text', { x: M.l - 6, y: y(t) + 4, 'text-anchor': 'end' }, peakMode ? `${t}%` : fmtRate(t)));
  }
  const every = yearStep(bins.at(-1).y1 - bins[i0].y0, narrow);
  bins.forEach((b, i) => {
    if (i < i0 || (b.y0 % every !== 0 && i !== i0)) return;
    ax.append(el('text', { x: x(i), y: H - 8, 'text-anchor': 'middle' }, String(b.y0)));
  });
  // The seam: scans to the left, the paper's web site to the right.
  const seam = bins.findIndex(isWeb);
  if (seam > i0) {
    const sx = (x(seam - 1) + x(seam)) / 2;
    ax.append(el('line', { x1: sx, x2: sx, y1: M.t, y2: M.t + ih, class: 'seam' }));
    // Above the plot area: inside it, the label sat on the very spot every line peaks at 100%.
    ax.append(el('text', { x: sx + 4, y: M.t - 2, 'text-anchor': 'start', class: 'seamlab' }, 'web'));
  }
  svg.append(ax);

  const labels = [];
  for (const s of current) {
    const c = COLORS[s.slot];
    // Two paths: solid over the scans, dashed from the last scanned period on, so the
    // change of source shows in the line itself and not only in a footnote.
    const path = (lo, to) => {
      let d = '', pen = false;
      const v = vals.get(s);
      for (let i = Math.max(lo, i0); i <= to; i++) {
        const r = v[i];
        if (r == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(r).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const cut = seam > 0 ? seam - 1 : bins.length - 1;
    svg.append(el('path', { d: path(0, cut), class: 'ln', stroke: c }));
    if (seam > 0) svg.append(el('path', { d: path(cut, bins.length - 1), class: 'ln web', stroke: c }));
    // Direct labels only for lines that reach the right edge: a phrase stops at 2014, and a
    // label out at 2026 would claim a value there. The legend still names it.
    const last = s.rates.length - 1;
    if (vals.get(s)[last] != null) labels.push({ s, y: y(vals.get(s)[last]) });
    const li = document.createElement('li');
    li.innerHTML = `<span class="sw" style="background:${c}"></span><span></span>` +
      `<span class="peak"></span>`;
    li.children[1].textContent = s.term;
    li.children[2].textContent = peakNote(s.rates, bins);
    legend.append(li);
  }
  // Direct labels at the right end, pushed apart so two lines ending close don't overprint.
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
  const step = iw / (bins.length - 1 - i0);
  bins.forEach((b, i) => {
    if (i < i0) return;
    const r = el('rect', { x: x(i) - step / 2, y: M.t, width: step, height: ih + M.b, 'data-i': i });
    hit.append(r);
  });
  svg.append(hit);
  // Nothing above zero: no axis to read, so no chart (the legend and status still say why).
  if (!plotted(current)) { unpin = () => {}; drawTable(); return; }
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
    const b = bins[i];
    const web = isWeb(b);
    const upTo = i === bins.length - 1 && web ? `, to ${dayLabel(b.end)}` : '';
    tip.innerHTML = `<h3>${b.y0}–${b.y1}${web ? ' · web' : ''}</h3><table></table><div class="links"></div>` +
      `<div class="per" style="font-size:11px;color:var(--ink-3);margin-top:4px">${totals[i].toLocaleString('en-US')} ${web ? 'posts on stanforddaily.com' : 'articles'} that period${upTo}</div>` +
      /* A property of the period, not of the search, so it shows on any hover of a bin the
       * index marks -- a misread scan undercounts ordinary words too, not just short ones.
       * isNoisyBin() is false for web bins and for anything unmeasured. */
      (isNoisyBin(NOISE, b)
        ? `<div class="noise" style="font-size:11px;color:var(--ink-3);margin-top:2px">⚠ these scans are rough: ${Math.round(noiseRatio(NOISE, b))}× the median period for misread words</div>`
        : '') +
      `<div class="years">${pinned === i ? '' : 'Click to see each year.'}</div>`;
    const tb = tip.querySelector('table');
    const links = tip.querySelector('.links');
    for (const s of [...current].sort((a, c) => (c.rates[i] ?? -1) - (a.rates[i] ?? -1))) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><span class="sw" style="background:${COLORS[s.slot]}"></span></td><td class="v"></td>`;
      tr.children[0].append(s.term);
      const pct = peakMode && vals.get(s)[i] != null ? ` · ${Math.round(vals.get(s)[i])}% of peak` : '';
      tr.children[1].textContent = s.counts[i] == null ? 'phrase: not counted' : `${fmtRate(s.rates[i])}  (${s.counts[i].toLocaleString('en-US')})${pct}`;
      tb.append(tr);
      if (s.counts[i] > 0) {
        const a = document.createElement('a');
        a.href = archiveUrl(s.term, b); a.target = '_blank'; a.rel = 'noopener';
        a.textContent = web ? `Search “${s.term}” on stanforddaily.com →` : `Read “${s.term}”, ${b.y0}–${b.y1} →`;
        links.append(a);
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
    if (pinned >= 0) {
      const want = pinned;
      drawYears(tip.querySelector('.years'), want, () => pinned === want && tip.isConnected);
    }
  });
  unpin = () => { pinned = -1; focus(-1); };

  drawTable();
}

function drawTable() {
  const t = $('table');
  // No series at all (only ignored words, or none asked): the disclosure would open onto nothing.
  $('tableBox').hidden = !current.length;
  if (!current.length) { t.replaceChildren(); return; }
  const tbl = document.createElement('table');
  const head = document.createElement('tr');
  head.innerHTML = '<th>Years</th><th>Articles</th>';
  for (const s of current) { const th = document.createElement('th'); th.textContent = `${s.term} / 10k`; head.append(th); }
  tbl.append(head);
  bins.forEach((b, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${b.y0}–${b.y1}</td><td>${totals[i].toLocaleString('en-US')}</td>`;
    for (const s of current) { const td = document.createElement('td'); td.textContent = fmtRate(s.rates[i]); tr.append(td); }
    tbl.append(tr);
  });
  t.replaceChildren(tbl);
}

async function main() {
  try {
    DATA = await (await fetch('data/presets.json')).json();
    /* Fails soft on purpose: without it ocrNote() falls back to the plain warning, which is
     * still true. A broken fetch must never read as "these scans are clean". */
    try { NOISE = await (await fetch('data/ocr-noise.json')).json(); } catch { NOISE = null; }
  } catch (e) {
    setStatus('Could not load the chart data. Try reloading.', true);
    return;
  }
  totals = DATA.totals; yearTotals = DATA.yearTotals;
  for (const [w, c] of Object.entries(DATA.counts)) { cache.set(w, c); tailOf.set(w, DATA.webLast); }
  if (DATA.webScale > 0) $('scale').textContent = DATA.webScale.toFixed(2);
  const ul = $('presets');
  for (const p of DATA.presets) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = p.label; b.dataset.terms = p.terms.join(',');
    b.addEventListener('click', () => show(p.terms));
    li.append(b); ul.append(li);
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') unpin(); });
  $('form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('q').value; show(parseTerms(v), { dropped: droppedTerms(v) }); });
  let lastW = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; draw(); } });
  scale = decodeScale(location.search);
  const setScale = (v) => {
    scale = v;
    for (const b of document.querySelectorAll('#scaleBtns button')) b.setAttribute('aria-pressed', String(b.dataset.scale === scale));
    $('chartTitle').textContent = scale === 'peak'
      ? 'Each word as a percent of its own peak, in articles per 10,000' : 'Articles mentioning each word, per 10,000 articles';
  };
  setScale(scale);
  for (const b of document.querySelectorAll('#scaleBtns button')) {
    b.addEventListener('click', () => {
      setScale(b.dataset.scale);
      history.replaceState(null, '', location.pathname + encodeState(shown, scale, from));
      unpin(); draw();
    });
  }
  // The year window, set the same way as the scale.
  setFrom(decodeFrom(location.search));
  for (const b of document.querySelectorAll('#fromBtns button')) {
    b.addEventListener('click', () => chooseFrom(b.dataset.from ? +b.dataset.from : null));
  }
  const fromUrl = decodeState(location.search);
  await show(fromUrl && fromUrl.length ? fromUrl : DATA.presets[0].terms, { push: !!fromUrl, dropped: decodeDropped(location.search) });
  extendTail();
}

main();
