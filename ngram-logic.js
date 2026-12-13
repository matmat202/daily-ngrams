/* Pure logic for Stanford Daily Ngrams: terms, bins, queries, rates, ticks, URL state.
 * No DOM here, so node can test every function the page depends on
 * (site/ngram-logic.test.mjs). */

export const API = 'https://ehabp6fuc5.execute-api.us-east-1.amazonaws.com/prod';
export const ARCHIVE = 'https://archives.stanforddaily.com';
// After the scans, the paper's own WordPress site. Its REST search returns a count in the
// X-WP-Total header for per_page=1, and CORS exposes that header to any origin.
export const WP = 'https://stanforddaily.com/wp-json/wp/v2/posts';
export const WP_SITE = 'https://stanforddaily.com';
// The digitised run: first issue 1892-09-19, last 2014-06-13 (the archive's own bounds).
export const FIRST = '1892-09-19';
export const LAST = '2014-06-13';
export const MAX_TERMS = 4;
export const PER = 10000; // rates are "articles per 10,000"
// The web years. WEB_LAST is the last day the baked web totals were counted to; a live
// count must stop on the same day or a growing numerator meets a frozen denominator.
// build.py reads both from this file, so there is one place to move them.
export const WEB_FIRST = '2015-01-01';
export const WEB_LAST = '2026-10-25';

// Five-year bins. Each bin's dates are clipped to its source's run, so the first and the
// last of each are partial, and that is why every count is divided by its own bin's total.
// src 'print' is the scanned archive (1892-2014), 'web' is stanforddaily.com (2015-).
export const clipBins = (src, first, last) => {
  const out = [];
  const y0 = +first.slice(0, 4), yN = +last.slice(0, 4);
  for (let y = y0 - (y0 % 5); y <= yN; y += 5) {
    const start = `${y}-01-01` < first ? first : `${y}-01-01`;
    const end = `${y + 4}-12-31` > last ? last : `${y + 4}-12-31`;
    out.push({ y0: Math.max(y, y0), y1: Math.min(y + 4, yN), start, end, src });
  }
  return out;
};
export const BINS = [...clipBins('print', FIRST, LAST), ...clipBins('web', WEB_FIRST, WEB_LAST)];
export const isWeb = (b) => b.src === 'web';

/* The calendar years inside one bin, each clipped to the bin the same way, so a clicked
 * period can be split without a gap or overlap. build.py years() cuts the same dates for
 * the per-year totals; data.yearTotals[y - 1892] is year y's denominator (no year is in
 * both sources: print stops in 2014, web starts in 2015). */
export const YEAR0 = 1892;
export function yearBins(bin) {
  const out = [];
  for (let y = bin.y0; y <= bin.y1; y++) {
    const s = `${y}-01-01`, e = `${y}-12-31`;
    out.push({ y0: y, y1: y, start: s < bin.start ? bin.start : s, end: e > bin.end ? bin.end : e, src: bin.src });
  }
  return out;
}

/* Per-year rates for one bin: counts[k] over yearTotals for bin.y0 + k, web years
 * divided by webScale like their bin. */
export const yearRates = (counts, bin, yearTotals, webScale = 1) =>
  scaled(rates(counts, yearBins(bin).map((b) => yearTotals[b.y0 - YEAR0])), yearBins(bin), webScale);

/* The live tail. The baked web totals stop at WEB_LAST, so on their own the page could
 * never show a post newer than its last build, and "to today" grew falser every day. The
 * page asks stanforddaily.com for each open year's total to today (one request now) and
 * moves the last bin's end there; every word's last count is then asked to the same day,
 * so numerator and denominator stop together. Null when there is nothing to move. A new
 * five-year bin (2030) changes the chart's shape and needs a build, so the end is clamped
 * to the last bin's span. `today` is the site's own date (America/Los_Angeles). */
export function tailPlan(bins, today) {
  const last = bins.at(-1);
  if (!last || !isWeb(last) || !/^\d{4}-\d{2}-\d{2}$/.test(String(today ?? ''))) return null;
  const span = `${last.y0 - (last.y0 % 5) + 4}-12-31`;
  const end = today > span ? span : today;
  if (end <= last.end) return null;
  const bin = { ...last, y1: +end.slice(0, 4), end };
  return { bin, years: yearBins(bin).filter((y) => y.y0 >= +last.end.slice(0, 4)) };
}

/* The plan plus the live year totals -> { bins, totals, yearTotals }, new arrays, or null
 * to keep the baked run. The bin's total is the sum of its years, the same identity the
 * build holds, so it cannot disagree with the per-year drill-down. A live year that holds
 * fewer posts than the baked, shorter count of it is a bad answer, not a deletion spree. */
export function applyTail(bins, totals, yearTotals, plan, yearCounts) {
  if (!plan || !Array.isArray(yearCounts) || yearCounts.length !== plan.years.length) return null;
  if (!yearCounts.every((n) => Number.isInteger(n) && n > 0)) return null;
  const yt = yearTotals.slice();
  for (const [k, y] of plan.years.entries()) {
    const baked = yt[y.y0 - YEAR0];
    if (baked > 0 && yearCounts[k] < baked * 0.95) return null;
    yt[y.y0 - YEAR0] = yearCounts[k];
  }
  const t = totals.slice();
  t[t.length - 1] = yearBins(plan.bin).reduce((a, y) => a + yt[y.y0 - YEAR0], 0);
  return { bins: [...bins.slice(0, -1), plan.bin], totals: t, yearTotals: yt };
}

// "2026-11-12" -> "Nov 12, 2026": how far the open period runs, for the tooltip.
export const dayLabel = (d) => new Date(d + 'T12:00:00Z')
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export const binLabel = (b) => `${b.y0}–${String(b.y1).slice(2)}`;

/* A term the search index can take literally. Lucene has a dozen operators; rather than
 * escape them all, keep letters (any script), digits, spaces, apostrophes and hyphens, and
 * drop the rest. Returns null when nothing searchable is left. */
export function cleanTerm(s) {
  const t = String(s ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ')
    .replace(/(^|\s)['-]+|['-]+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || !/[\p{L}\p{N}]/u.test(t)) return null;
  return t.slice(0, 40).trim();
}

/* "computer, internet ,Big Game" -> ["computer","internet","big game"]: comma-separated,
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

/* The clean, distinct terms parseTerms leaves out past MAX_TERMS, so the page can say so
 * instead of charting four of five without a word. */
export function droppedTerms(input) {
  const kept = new Set(parseTerms(input)), seen = new Set(), out = [];
  for (const raw of String(input ?? '').split(',')) {
    const t = cleanTerm(raw);
    if (t && !kept.has(t) && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

// One word is a term query; anything with a space or hyphen is a phrase.
export const termClause = (t) => (/[ -]/.test(t) ? `"${t}"` : t);

export function lucene(term, bin) {
  const date = `publish_date:[${bin.start}T00:00:00Z TO ${bin.end}T23:59:59Z]`;
  const text = term == null ? '' : `article_text:${termClause(term)} AND `;
  return `${text}${date} AND (article_type:article)`;
}

export function countUrl(term, bin) {
  if (isWeb(bin)) return webCountUrl(term, bin);
  const p = new URLSearchParams({ 'q.parser': 'lucene', q: lucene(term, bin), size: '0' });
  return `${API}?${p}`;
}

/* WordPress search ANDs the words of a phrase and ignores quotes ("big game" matched 6.5x
 * the scans' phrase rate where the two overlap), so a phrase has no web count at all
 * rather than a wrong one. Single words track the scans within 1.1-1.5x. */
export const webCounts = (term) => term == null || !/[ -]/.test(term);

/* Two-letter words also match scraps of misread scan text: in the scans "ai" is mostly
 * "at" ("ai the Pac-10s", "ai-large"), and the 2000-04 scans are the worst, where "ai" ran
 * 7x and "il" 4x their neighbouring periods (measured 2026-12-06). The page says so rather
 * than drawing an "AI" boom in 2000. (A phrase is never this short.) */
export const OCR_SHORT = 2;
export const ocrNoisy = (term) => typeof term === 'string' && term !== '' && [...term].length <= OCR_SHORT;

/* HOW NOISY EACH PERIOD'S SCANS ACTUALLY ARE. ocrNoisy above says a two-letter word is
 * suspect everywhere; that is true but blunt, and the sentence it drove named 2000-04 off
 * three hand-picked words. data/ocr-noise.json measures it: four tokens that are not
 * English words and not plausible abbreviations (tbe, thc, tlie, iu -- misreads of "the"
 * and "in") counted per 10k articles in each print bin, by scrape_ocr_noise.py. The
 * generator holds the token list and the threshold, so a re-scrape cannot be hand-edited
 * away. It excludes "ai" and "il" on purpose: the index exists to discount those two, and
 * building it from them would make the warning evidence for itself.
 *
 * A bin is noisy at NOISY_AT x the median bin (the file carries both). On the 2026-12-07
 * measurement that is 1892-94 (1533/10k), 1895-99 (655) and 2000-04 (856) against a median
 * of 170 -- and the 1890s pair is the part the old hardcoded sentence never mentioned. */
const binKey = (b) => (b && b.y0 != null && b.y1 != null ? `${b.y0}-${b.y1}` : null);

/* The measured rate for one bin, or null when the file is absent, the bin is a web bin, or
 * this bin was never measured. Null means "not known", never "clean". */
export function noiseAt(noise, bin) {
  if (!noise || !noise.bins || !bin || isWeb(bin)) return null;
  const row = noise.bins[binKey(bin)];
  const v = row && row.per10k;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/* The bin's rate as a multiple of the median bin. Null when either side is unknown or the
 * median is not a usable denominator. */
export function noiseRatio(noise, bin) {
  const v = noiseAt(noise, bin);
  const med = noise && noise.median_per10k;
  if (v == null || typeof med !== 'number' || !(med > 0)) return null;
  return v / med;
}

export function isNoisyBin(noise, bin) {
  const r = noiseRatio(noise, bin);
  const at = noise && noise.noisy_at;
  if (r == null || typeof at !== 'number' || !(at > 0)) return false;
  return r >= at;
}

/* Every measured bin at or above the threshold, in the order given. */
export const noisyBins = (noise, bins) => (bins || []).filter((b) => isNoisyBin(noise, b));

/* "1892–94, 1895–99 and 2000–04" — an Oxford-less list the note reads inline. */
export function joinLabels(labels) {
  const l = (labels || []).filter(Boolean);
  if (!l.length) return '';
  if (l.length === 1) return l[0];
  return `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
}

/* The sentence the page shows when a two-letter term is drawn. Falls back to the plain
 * warning when the measurement is missing, rather than claiming a clean archive. */
export function ocrNote(terms, noise, bins) {
  const named = (terms || []).filter(Boolean);
  if (!named.length) return null;
  const lead = `${named.map((t) => `“${t}”`).join(', ')}: a two-letter word also `
    + 'matches scraps of misread scan text (in the scans “ai” is mostly “at”), '
    + 'so the line before 2015 overcounts';
  const bad = noisyBins(noise, bins);
  if (!bad.length) return `${lead}.`;
  const at = bad.map((b) => binLabel(b));
  return `${lead}, worst in ${joinLabels(at)}, whose scans run `
    + `${bad.map((b) => `${Math.round(noiseRatio(noise, b))}×`).join('/')} `
    + 'the median period for misread words.';
}

const shiftDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
/* after/before are both strict, so one second before the first day to midnight after the
 * last: adjacent bins then share no second and drop none. */
export function webCountUrl(term, bin) {
  const p = new URLSearchParams({
    per_page: '1', _fields: 'id',
    after: `${shiftDay(bin.start, -1)}T23:59:59`, before: `${shiftDay(bin.end, 1)}T00:00:00`,
  });
  if (term != null) p.set('search', term);
  return `${WP}?${p}`;
}

// The archive's own search page for the same word and dates: the way to read the articles.
// The web years go to the site's search, which cannot take dates.
export function archiveUrl(term, bin) {
  if (isWeb(bin)) return `${WP_SITE}/?${new URLSearchParams({ s: term })}`;
  const p = new URLSearchParams({
    article_text: termClause(term), start_date: bin.start, end_date: bin.end,
    page: '1', pagelen: '20', article_type_article: 'true',
    article_type_advertisement: 'false', sort: 'relevance',
  });
  return `${ARCHIVE}/search?${p}`;
}

/* Counts -> rates per PER articles. A bin with no total (should not happen) or a missing
 * count is null, never 0: "no data" and "never said" must not draw the same. */
export function rates(counts, totals) {
  return totals.map((tot, i) => {
    const c = counts[i];
    if (!tot || c == null || !Number.isFinite(c)) return null;
    return (c / tot) * PER;
  });
}

/* A word the archive's index does not keep (the, not, will, it, ...) matches EVERY article:
 * its count is the bin's exact total in all 25 scanned bins, while "stanford", the commonest
 * real word tried, never passes 72% (measured 2026-11-19). The web search drops the same
 * words the other way, to ~0 posts. Neither half is a count of the word, so such a word is
 * not drawn. All scanned bins must agree, and at least 3 must be known, so a missing count
 * or a tiny early bin cannot flag a real word. */
export function ignoredByIndex(counts, totals, bins) {
  let seen = 0;
  for (let i = 0; i < bins.length; i++) {
    if (isWeb(bins[i]) || !(totals[i] > 0) || counts?.[i] == null) continue;
    if (counts[i] !== totals[i]) return false;
    seen++;
  }
  return seen >= 3;
}

/* Web rates divided by webScale: the web posts run ~1.2x the scans' rate for the same
 * word in the years both cover (build.py measures it), so the line does not jump at 2015
 * for a reason that is only the change of source. */
export const scaled = (rs, bins, k) => rs.map((r, i) => (r == null || !isWeb(bins[i]) || !(k > 0) ? r : r / k));

// The highest bin, ties to the earliest. Null when every bin is null or zero.
export function peak(rs) {
  let best = -1;
  rs.forEach((r, i) => { if (r != null && r > 0 && (best < 0 || r > rs[best])) best = i; });
  return best < 0 ? null : best;
}

/* A bin still being counted: the web's last five-year period, which ends today (or on the
 * build day) rather than on its 31 December. Its total is a fraction of a full period's and
 * still growing, so a word that peaks there has peaked only so far. The print archive's last
 * bin is partial too, but closed: the scans stop in 2014 and will not grow. */
export const isOpen = (b) => !!b && isWeb(b) && b.end < `${b.y0 - (b.y0 % 5) + 4}-12-31`;

// The legend's note for one word: "· never", "· peak 1995–99", or "· peak 2025–26 so far".
export function peakNote(rs, bins) {
  const p = peak(rs);
  if (p == null) return '· never';
  return `· peak ${binLabel(bins[p])}${isOpen(bins[p]) ? ' so far' : ''}`;
}

/* Whether a chart has anything to draw: some series has a rate above zero. A never-said
 * word, or only words the index ignores, would draw a bare 0-1.00 axis, so the page shows
 * the legend and the message without one. */
export const plotted = (series) => (series ?? []).some((s) => peak(s?.rates ?? []) != null);

/* The "each at its peak" scale: rates -> percent of the series' own highest value, so a
 * word that peaks at 30 per 10,000 is not flattened against one that peaks at 1,800. Null
 * stays null ("not counted"); a series with no positive value is all null, never a flat 0%,
 * because a word never printed has no peak to be a share of. */
export function relative(rs) {
  const max = Math.max(0, ...rs.filter((r) => r != null));
  if (!(max > 0)) return rs.map(() => null);
  return rs.map((r) => (r == null ? null : (100 * r) / max));
}
export const PEAK_TICKS = [0, 25, 50, 75, 100];

/* The year window. On the full 1892-to-today axis a word of the 2020s (covid, zoom) lives
 * in its last three points, about 20 px on a phone; "Since 1990" gives those points the
 * whole width and the y-axis their own maximum. FROMS are the windows the page offers
 * (null = every year). windowStart is the first bin index drawn: the first bin starting
 * at or after `from`, or 0 when that would leave fewer than two points to draw a line. */
export const FROMS = [null, 1960, 1990];
export function windowStart(bins, from) {
  if (from == null || !bins?.length) return 0;
  const i = bins.findIndex((b) => b.y0 >= from);
  return i < 0 || i > bins.length - 2 ? 0 : i;
}

/* How often to label the x-axis, in years, for a window of `years` (first bin's start to
 * last bin's end): every 20 on the full run (40 on a phone), finer as the window shrinks,
 * so a short window does not show one lonely label. */
export function yearStep(years, narrow) {
  if (years > 80) return narrow ? 40 : 20;
  if (years > 40) return narrow ? 20 : 10;
  return narrow ? 10 : 5;
}

/* The largest value drawn from index i0 on, for the y-axis: a word's 1940s peak must not
 * keep the axis tall once the window starts at 1990. */
export const windowMax = (series, i0) =>
  Math.max(0, ...series.flatMap((v) => v.slice(i0).filter((r) => r != null)));

/* The window to suggest for what is drawn, or null. A word of the 2020s on the full axis
 * is a flat line and a spike in the last 20 px of a phone; the "Since" buttons fix that but
 * sit unpressed above a chart that does not say it needs them. Suggest the LATEST offered
 * window later than the current one before which every drawn word stays at or under
 * SUGGEST_SHARE of its own peak, so a word with a real earlier life (a 1918 spike at a
 * fifth of its peak) is never offered a window that would hide it. A word never found
 * does not count either way; nothing found at all suggests nothing. And only a squeeze is
 * worth a nudge: the window must keep at most the last third of the points now drawn, so
 * "Computers arrive" (quiet before 1960, half the axis) is left alone on the landing page. */
export const SUGGEST_SHARE = 0.05;
export function suggestFrom(bins, series, from) {
  const live = (series || []).filter((rs) => rs.some((r) => r > 0));
  if (!live.length) return null;
  const n = bins?.length ?? 0, cur = windowStart(bins, from);
  // The squeeze bound also rules out the current window and every earlier one, and
  // null (all years) starts at 0, so it is skipped too.
  for (const f of [...FROMS].sort((a, b) => b - a)) {
    const i0 = windowStart(bins, f);
    if (i0 === 0 || 3 * (n - i0) > n - cur) continue;
    const quiet = live.every((rs) => {
      const peak = Math.max(...rs.filter((r) => r != null));
      return rs.slice(0, i0).every((r) => r <= SUGGEST_SHARE * peak); // null <= x: an uncounted bin is quiet
    });
    if (quiet) return f;
  }
  return null;
}

/* Axis ticks: 0 and round steps (1/2/5 x 10^n) to at least max, 3-6 ticks. */
export function niceTicks(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step - 1e-9) * step;
  const out = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function fmtRate(r) {
  if (r == null) return '—';
  if (r === 0) return '0';
  if (r >= 100) return Math.round(r).toLocaleString('en-US');
  if (r >= 10) return r.toFixed(1);
  if (r >= 1) return r.toFixed(2);
  return r.toPrecision(2);
}

// URL state: ?q=computer,big+game. Read with parseTerms so a hand-edited URL is cleaned
// the same way the input box is.
// &scale=peak rides along only when it is not the default, so old links stay what they were.
// &from=1990 likewise, and only for a window the page offers (FROMS).
export const encodeState = (terms, scale = 'rate', from = null) => {
  const parts = [];
  if (terms.length) parts.push(`q=${terms.map(encodeURIComponent).join(',')}`);
  if (scale === 'peak') parts.push('scale=peak');
  if (FROMS.includes(from) && from != null) parts.push(`from=${from}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
export const decodeFrom = (search) => {
  const v = new URLSearchParams(search || '').get('from');
  return FROMS.find((f) => f != null && String(f) === v) ?? null;
};
export const decodeScale = (search) => (new URLSearchParams(search || '').get('scale') === 'peak' ? 'peak' : 'rate');
export function decodeState(search) {
  const q = new URLSearchParams(search || '').get('q');
  return q == null ? null : parseTerms(q);
}

// The words a shared ?q= link names past the four it can draw, so the page can say so.
export const decodeDropped = (search) => droppedTerms(new URLSearchParams(search || '').get('q') ?? '');

/* Run fn over items with at most `limit` in flight; results keep the input order. The
 * archive is a student paper's search box, not a CDN, so a word costs 25 requests and
 * this keeps them from all landing at once. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* End-of-line labels sit in the chart's right margin. A fixed margin with a 13-character cap
 * cut "sustainability" (a courses preset) to "sustainabili…", and on a phone the 74px margin
 * clipped even that past the edge. The margin now grows to the widest label as the page's
 * own font measures it, up to `max`; only a label wider than that is shortened, by whole
 * characters, until it and its "…" fit. `measure(text)` returns CSS px. */
export function fitLabels(terms, measure, { min = 24, max = 120, pad = 8, gap = 4 } = {}) {
  const room = max - pad - gap;
  const texts = terms.map((t) => {
    if (measure(t) <= room) return t;
    let n = t.length - 1;
    while (n > 1 && measure(t.slice(0, n).trimEnd() + '…') > room) n--;
    return t.slice(0, n).trimEnd() + '…';
  });
  const widest = Math.max(0, ...texts.map(measure));
  return { margin: Math.max(min, Math.min(max, Math.ceil(widest) + pad + gap)), texts };
}
