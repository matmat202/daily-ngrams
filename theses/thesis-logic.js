/* Pure logic for Stanford Thesis Ngrams: terms, matching, bins, counts, URL state.
 * No DOM here, so node can test every function the page depends on
 * (thesis-logic.test.mjs). The chart helpers shared with the Daily page (ticks, rate
 * formatting, peak) are imported from ../ngram-logic.js rather than copied. */
export { niceTicks, fmtRate, peak, fitLabels, relative, PEAK_TICKS } from '../ngram-logic.js';
import { peak } from '../ngram-logic.js';
// The year window too: on the 1910-to-today axis 'internet' and 'software' live in the last
// few points, and "Since 1990" gives them the width and the y-axis their own maximum.
export { FROMS, windowStart, yearStep, windowMax } from '../ngram-logic.js';
import { FROMS } from '../ngram-logic.js';

export const MAX_TERMS = 4;
export const PER = 1000; // rates are "titles per 1,000"
export const STEP = 5;
export const VIEW = 'https://searchworks.stanford.edu/view/';

/* Lower case, accents off, curly quotes straight: "Émile’s" and "emile's" are one word. The
 * titles are folded by the same function when the data loads, so both sides agree. */
export function fold(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'");
}

/* A term the matcher can take literally: letters (any script), digits, spaces, apostrophes,
 * hyphens, and one trailing * for a prefix ("neur*"). Anything else becomes a space. Null
 * when nothing searchable is left, or when a prefix is shorter than 3 letters ("a*" would
 * match most titles and say nothing). */
export function cleanTerm(s) {
  let t = fold(s).replace(/[^\p{L}\p{N}' *-]+/gu, ' ');
  const star = /\*\s*$/.test(t);
  t = t.replace(/\*/g, ' ')
    .replace(/(^|\s)['-]+|['-]+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  if (!t || !/[\p{L}\p{N}]/u.test(t)) return null;
  if (star) {
    if (t.replace(/[^\p{L}\p{N}]/gu, '').length < 3 || / /.test(t)) return null;
    return `${t}*`;
  }
  return t;
}

/* "neural, deep learning ,Neural" -> ["neural", "deep learning"]: comma-separated,
 * cleaned, de-duplicated, at most MAX_TERMS. */
export function parseTerms(input) {
  const seen = new Set();
  const out = [];
  for (const raw of String(input ?? '').split(',')) {
    const t = cleanTerm(raw);
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const W = '[\\p{L}\\p{N}]';

/* The regex a folded title is tested with. Whole words only, so "art" is not "party".
 * A single word also matches its plural (-s, -es), so "network" finds "networks"; a
 * phrase matches as typed, with any run of spaces or hyphens between its words; "neur*"
 * matches any word that starts with neur. */
export function matcher(term) {
  const t = cleanTerm(term);
  if (!t) return null;
  if (t.endsWith('*')) return new RegExp(`(?<!${W})${esc(t.slice(0, -1))}${W}*`, 'u');
  const words = t.split(/[ -]+/).filter(Boolean).map(esc);
  const body = words.join('[ -]+');
  const plural = words.length === 1 ? '(?:e?s)?' : '';
  return new RegExp(`(?<!${W})${body}${plural}(?!${W})`, 'u');
}

/* Five-year bins on round years, the first and last clipped to the data's own span. */
export function bins(first, last, step = STEP) {
  const out = [];
  for (let y = first - (first % step); y <= last; y += step) {
    out.push({ y0: Math.max(y, first), y1: Math.min(y + step - 1, last) });
  }
  return out;
}
// 'Department of Physics' -> 'Physics' for the menu; build.py short() does the same.
export const shortDept = (d) => String(d).replace(/^(Department of|Dept\. of) /, '');

export const binOf = (bs, year) => bs.findIndex((b) => year >= b.y0 && year <= b.y1);
export const binLabel = (b) => (b.y0 === b.y1 ? String(b.y0) : `${b.y0}–${String(b.y1).slice(2)}`);
// The last bin is still filling when it stops short of its five years (2025–26, fetched in
// 2026): a word peaking there has peaked "so far", as on the Daily page. Only the last bin
// can stop short: a clipped first bin (1893–94) still ends where its five years do.
export const isOpenBin = (bs, i) => !!bs[i] && bs[i].y1 < bs[i].y0 - (bs[i].y0 % STEP) + STEP - 1;
// The legend's note for one word: "· never", or "· peak 1970–74 · 458 titles", with
// " so far" after an open last bin.
export function peakNote(rs, cs, bs) {
  const p = peak(rs);
  if (p == null) return '· never';
  const n = cs.reduce((a, b) => a + b, 0);
  return `· peak ${binLabel(bs[p])}${isOpenBin(bs, p) ? ' so far' : ''} · ${n.toLocaleString('en-US')} titles`;
}

/* data/theses.tsv, one thesis a line: year, department index (-1: none), SearchWorks id,
 * title. The build writes it sorted by year. Lines that do not parse are dropped and
 * counted, not guessed at. */
export function parseRows(tsv) {
  const rows = [];
  let bad = 0;
  for (const line of String(tsv).split('\n')) {
    if (!line) continue;
    const [y, d, id, ...rest] = line.split('\t');
    const year = Number(y), dept = Number(d), title = rest.join('\t');
    if (!Number.isInteger(year) || !Number.isInteger(dept) || !id || !title) { bad++; continue; }
    rows.push({ year, dept, id, title, f: fold(title) });
  }
  return { rows, bad };
}

/* Titles per bin, and how many of them match each term, for one department or all
 * (dept = -1 means every thesis, including those with no department on record). */
export function totals(rows, bs, dept = -1) {
  const t = new Array(bs.length).fill(0);
  for (const r of rows) {
    if (dept >= 0 && r.dept !== dept) continue;
    const i = binOf(bs, r.year);
    if (i >= 0) t[i]++;
  }
  return t;
}

export function counts(rows, bs, term, dept = -1) {
  const re = matcher(term);
  const c = new Array(bs.length).fill(0);
  if (!re) return c;
  for (const r of rows) {
    if (dept >= 0 && r.dept !== dept) continue;
    if (!re.test(r.f)) continue;
    const i = binOf(bs, r.year);
    if (i >= 0) c[i]++;
  }
  return c;
}

/* Counts -> titles per PER. A bin with no titles at all is null, never 0: "no theses that
 * period" and "theses, but none used the word" must not draw the same. */
export function rates(cs, ts) {
  return ts.map((tot, i) => (!tot || cs[i] == null ? null : (cs[i] / tot) * PER));
}

/* Which departments' titles use a term most: titles matching it per department, over the
 * bins from i0 on (the year window the chart shows), most first and ties by department
 * index, at most n, and only departments with at least min of them. Theses with no
 * department on record (dept -1) are left out: they have nowhere to be tapped to. */
export const WHERE_MIN = 3;
export function whereUsed(rows, bs, term, i0 = 0, n = 5, min = WHERE_MIN) {
  const re = matcher(term);
  if (!re || !bs[i0]) return [];
  const y0 = bs[i0].y0, y1 = bs.at(-1).y1;
  const c = new Map();
  for (const r of rows) {
    if (r.dept < 0 || r.year < y0 || r.year > y1 || !re.test(r.f)) continue;
    c.set(r.dept, (c.get(r.dept) || 0) + 1);
  }
  return [...c].filter(([, k]) => k >= min).sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, n).map(([dept, k]) => ({ dept, n: k }));
}

/* The bins whose round year labels the x axis: every `every` years, and the window's first
 * bin too unless the next label sits under half a step away, where the two collide on a
 * phone (1910 against 1920 once read "19101920"). */
export function axisBins(bs, i0, every) {
  const round = (b) => b.y0 - (b.y0 % STEP);
  const out = [];
  bs.forEach((b, i) => { if (i > i0 && round(b) % every === 0) out.push(i); });
  if (bs[i0] && (!out.length || round(bs[out[0]]) - round(bs[i0]) >= every / 2)) out.unshift(i0);
  return out;
}

/* The matching titles in one bin, newest first, at most n: what the tooltip lists. */
export function examples(rows, bs, i, term, dept = -1, n = 5) {
  const re = matcher(term);
  if (!re || !bs[i]) return [];
  const { y0, y1 } = bs[i];
  const out = [];
  for (let k = rows.length - 1; k >= 0 && out.length < n; k--) {
    const r = rows[k];
    if (r.year < y0 || r.year > y1 || (dept >= 0 && r.dept !== dept)) continue;
    if (re.test(r.f)) out.push(r);
  }
  return out;
}

// URL state: ?q=neural,deep+learning&d=Department+of+Physics&scale=peak (scale is
// 'rate', titles per 1,000, unless the link asks for 'each at its peak'). Read with parseTerms so a
// hand-edited URL is cleaned the same way the input box is; an unknown department is
// dropped rather than charting an empty filter. &from=1990 is the year window, kept only
// for a window the page offers (FROMS), as on the Daily page.
export function encodeState(terms, deptName, scale = 'rate', from = null) {
  const p = new URLSearchParams();
  if (terms.length) p.set('q', terms.join(','));
  if (deptName) p.set('d', deptName);
  if (scale === 'peak') p.set('scale', 'peak');
  if (from != null && FROMS.includes(from)) p.set('from', String(from));
  const s = p.toString();
  return s ? `?${s}` : '';
}
// aliases maps a merged-away spelling of a department to the name it was merged into
// (build.py spelling()), so a link shared before the merge still opens that department.
export function decodeState(search, depts = [], aliases = {}) {
  const p = new URLSearchParams(search || '');
  const q = p.get('q');
  const name = p.get('d');
  const d = depts.indexOf(Object.hasOwn(aliases, name) ? aliases[name] : name);
  const from = FROMS.find((f) => f != null && String(f) === p.get('from')) ?? null;
  return { terms: q == null ? null : parseTerms(q), dept: d, scale: p.get('scale') === 'peak' ? 'peak' : 'rate', from };
}
