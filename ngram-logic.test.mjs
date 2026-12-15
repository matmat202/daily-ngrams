// node site/ngram-logic.test.mjs — every pure function the page depends on, plus the
// shipped data checked against the logic that reads it. Exit 1 on any failure.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as L from './ngram-logic.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
// JSON.stringify turns NaN and +-Infinity into `null`, so a plain stringify compare cannot
// tell a NaN from a deliberate null -- and this module returns null for "not counted". That
// blindness let `relative`'s `max > 0` guard be flipped to `max >= 0` (0/0 -> NaN) with every
// test still passing. J() tags non-finite numbers so they can never read as null.
const J = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? `#${x}` : x));
const eq = (name, a, b) => ok(name, J(a) === J(b), `got ${J(a)} want ${J(b)}`);

// --- bins ---------------------------------------------------------------------------
const PRINT = L.BINS.filter((b) => b.src === 'print'), WEB = L.BINS.filter(L.isWeb);
eq('25 scanned five-year bins', PRINT.length, 25);
eq('3 web bins', WEB.map(L.binLabel), ['2015–19', '2020–24', '2025–26']);
eq('every bin names its source', L.BINS.every((b) => b.src === 'print' || b.src === 'web'), true);
eq('scans come first, then the web, never interleaved', L.BINS.findIndex(L.isWeb), 25);
eq('first bin starts at the first issue', L.BINS[0].start, '1892-09-19');
eq('first bin label is clipped', L.binLabel(L.BINS[0]), '1892–94');
eq('last scanned bin ends at the last issue', PRINT.at(-1).end, '2014-06-13');
eq('last scanned bin years', [PRINT.at(-1).y0, PRINT.at(-1).y1], [2010, 2014]);
eq('web starts on WEB_FIRST', WEB[0].start, L.WEB_FIRST);
eq('web ends on WEB_LAST, the day the baked totals stop', WEB.at(-1).end, L.WEB_LAST);
ok('the two sources share no day', PRINT.at(-1).end < WEB[0].start);
// contiguous within a source: each bin starts the day after the previous one ends, so no
// article is counted twice or dropped between bins
const contig = (bs) => bs.every((b, i) => i === 0 ||
  new Date(b.start + 'T00:00:00Z') - new Date(bs[i - 1].end + 'T00:00:00Z') === 86400000);
ok('scanned bins are contiguous with no gap or overlap', contig(PRINT));
ok('web bins are contiguous with no gap or overlap', contig(WEB));

// --- years inside a bin (the click drill-down) -------------------------------------
{
  const ys = L.BINS.flatMap(L.yearBins);
  eq('135 years in the run (123 scanned, 12 web)', ys.length, 135);
  eq('years run 1892..2026 with no year twice', ys.map((y) => y.y0), Array.from({ length: 135 }, (_, i) => 1892 + i));
  eq('first year starts at the first issue', ys[0].start, '1892-09-19');
  eq('last scanned year ends at the last issue', ys[122].end, '2014-06-13');
  eq('last year ends on WEB_LAST', ys.at(-1).end, L.WEB_LAST);
  eq('a year keeps its bin\'s source', [ys[122].src, ys[123].src], ['print', 'web']);
  eq('a full bin has five years', L.yearBins(L.BINS[10]).map((b) => b.y0), [1940, 1941, 1942, 1943, 1944]);
  eq('the clipped first bin has three', L.yearBins(L.BINS[0]).map((b) => b.y0), [1892, 1893, 1894]);
  // a bin's years tile it exactly: same first day, same last day, one day apart
  let tiles = true;
  for (const b of L.BINS) {
    const y = L.yearBins(b);
    if (y[0].start !== b.start || y.at(-1).end !== b.end) tiles = false;
    for (let i = 1; i < y.length; i++) {
      if (new Date(y[i].start + 'T00:00:00Z') - new Date(y[i - 1].end + 'T00:00:00Z') !== 86400000) tiles = false;
    }
  }
  ok("each bin's years tile it with no gap or overlap", tiles);
  // the rate for year k must divide by year k's own total, not the bin's or a neighbour's
  const tot = Array.from({ length: 123 }, (_, i) => 1000 + i);
  const r = L.yearRates([10, 20, 30, 40, 50], L.BINS[10], tot);
  eq('yearRates divides by each year\'s own total', r.map((x) => +x.toFixed(4)),
    [1940, 1941, 1942, 1943, 1944].map((y, k) => +(((k + 1) * 10) / (1000 + y - 1892) * 1e4).toFixed(4)));
  const tot2 = Array.from({ length: 135 }, () => 1000);
  eq('yearRates divides web years by the scale', L.yearRates([20, 40], WEB[2], tot2, 2), [100, 200]);
  eq('yearRates leaves web years alone with no scale', L.yearRates([20, 40], WEB[2], tot2), [200, 400]);
  eq('yearRates leaves scanned years alone', L.yearRates([20], L.BINS[0], tot2, 2).slice(0, 1), [200]);
}

// --- terms --------------------------------------------------------------------------
eq('lower-cased and trimmed', L.cleanTerm('  Computer '), 'computer');
eq('lucene operators dropped', L.cleanTerm('war* AND (peace)'), 'war and peace');
eq('quotes dropped', L.cleanTerm('"big game"'), 'big game');
eq('colon cannot inject a field', L.cleanTerm('publish_date:[1900 TO 2000]'), 'publish date 1900 to 2000');
eq('curly apostrophe kept as straight', L.cleanTerm('Women’s'), "women's");
eq('hyphenated word kept', L.cleanTerm('co-ed'), 'co-ed');
eq('stray hyphens trimmed', L.cleanTerm('- war -'), 'war');
// Two edges of the same two replaces, neither reachable from the cases above.
//  (a) the /g on the curly-quote replace: 'Women’s' has ONE, so dropping the flag changes
//      nothing. A second one is lost to the operator strip and becomes a word break.
//  (b) the leading-junk '+'. As '*' it matches the EMPTY string at ^ before the leading space,
//      which consumes the only turn the '(^|\s)' branch had at index 0, so the leading hyphen
//      survives. '- war -' above has no leading space; a quoted phrase makes one.
eq('two curly apostrophes, not just the first', L.cleanTerm('rock’n’roll'), "rock'n'roll");
eq('a quoted phrase loses its hyphens at both ends', L.cleanTerm('"-war-"'), 'war');
eq('non-latin letters kept', L.cleanTerm('Ñandú'), 'ñandú');
eq('punctuation only is null', L.cleanTerm('*&^%'), null);
eq('empty is null', L.cleanTerm(''), null);
eq('null is null', L.cleanTerm(null), null);
// ?? not ||: only null/undefined mean "nothing"; a 0 is the term "0" (bin/mutate survivor).
eq('0 is the term "0"', L.cleanTerm(0), '0');
eq('parseTerms(0) is ["0"]', L.parseTerms(0), ['0']);
ok('long input capped', L.cleanTerm('a'.repeat(100)).length <= 40);
eq('comma list parsed', L.parseTerms('computer, Internet ,big game'), ['computer', 'internet', 'big game']);
eq('duplicates removed', L.parseTerms('war, War, WAR'), ['war']);
eq('blanks skipped', L.parseTerms(',,war,,'), ['war']);
eq('nothing dropped at four', L.droppedTerms('a, b, c, d'), []);
eq('the fifth and sixth are dropped, in order', L.droppedTerms('a, b, c, d, e, f'), ['e', 'f']);
eq('a duplicate past four is not "dropped"', L.droppedTerms('a, b, c, d, A, e, e'), ['e']);
eq('dropped are cleaned', L.droppedTerms('a,b,c,d, Big Game!'), ['big game']);
eq('nothing dropped from nothing', [L.droppedTerms(''), L.droppedTerms(null)], [[], []]);
eq('a shared link past four names what it left out', L.decodeDropped('?q=a,b,c,d,e%2C%20Big%20Game'), ['e', 'big game']);
eq('a link of four drops nothing', L.decodeDropped('?q=a,b,c,d'), []);
eq('no q, or no search at all, drops nothing', [L.decodeDropped('?x=1'), L.decodeDropped(''), L.decodeDropped(undefined)], [[], [], []]);
eq('capped at four', L.parseTerms('a1,b2,c3,d4,e5'), ['a1', 'b2', 'c3', 'd4']);

// --- queries ------------------------------------------------------------------------
const b = L.BINS[12];
eq('one word is a bare term', L.lucene('war', b),
  `article_text:war AND publish_date:[${b.start}T00:00:00Z TO ${b.end}T23:59:59Z] AND (article_type:article)`);
ok('two words are a phrase', L.lucene('big game', b).startsWith('article_text:"big game" AND'));
ok('hyphen is a phrase', L.lucene('co-ed', b).startsWith('article_text:"co-ed" AND'));
ok('null term counts every article', L.lucene(null, b).startsWith('publish_date:'));
ok('ads are excluded', L.lucene('war', b).endsWith('AND (article_type:article)'));
const cu = new URL(L.countUrl('big game', b));
eq('count url asks for no hits', cu.searchParams.get('size'), '0');
eq('count url uses lucene', cu.searchParams.get('q.parser'), 'lucene');
eq('count url round-trips the query', cu.searchParams.get('q'), L.lucene('big game', b));
const au = new URL(L.archiveUrl('big game', b));
eq('archive link is the archive search page', au.origin + au.pathname, 'https://archives.stanforddaily.com/search');
eq('archive link carries the phrase', au.searchParams.get('article_text'), '"big game"');
eq('archive link carries the dates', [au.searchParams.get('start_date'), au.searchParams.get('end_date')], [b.start, b.end]);

// --- the web source ---------------------------------------------------------------
{
  const w = WEB[0];
  eq('a web bin counts from the web', new URL(L.countUrl('war', w)).origin, 'https://stanforddaily.com');
  const u = new URL(L.webCountUrl('war', w));
  eq('web count asks for one post, ids only', [u.searchParams.get('per_page'), u.searchParams.get('_fields')], ['1', 'id']);
  eq('web count searches the word', u.searchParams.get('search'), 'war');
  eq('web after is one second before the first day', u.searchParams.get('after'), '2014-12-31T23:59:59');
  eq('web before is midnight after the last day', u.searchParams.get('before'), '2020-01-01T00:00:00');
  eq('null term counts every post', new URL(L.webCountUrl(null, w)).searchParams.has('search'), false);
  // adjacent web bins: one's before is the next one's after + 1 s, so no post is in both
  const a = new URL(L.webCountUrl('x', WEB[0])).searchParams.get('before');
  const n = new URL(L.webCountUrl('x', WEB[1])).searchParams.get('after');
  eq('adjacent web bins meet at the second', Date.parse(a + 'Z') - Date.parse(n + 'Z'), 1000);
  ok('one word counts on the web', L.webCounts('war'));
  ok('a phrase does not', !L.webCounts('big game'));
  ok('a hyphenated word does not', !L.webCounts('co-ed'));
  ok('a two-letter word is flagged as OCR-noisy', L.ocrNoisy('ai') && L.ocrNoisy('tv') && L.ocrNoisy('il'));
  ok('a one-letter word too', L.ocrNoisy('x'));
  eq('three letters, a phrase of short words, a hyphen, nothing: not flagged',
    ['gpt', 'ai ml', 'a-i', '', null, undefined, 0].map(L.ocrNoisy), [false, false, false, false, false, false, false]);
  ok('length counts characters, not UTF-16 units', L.ocrNoisy('𝔞𝔦') && !L.ocrNoisy('éaé'));
  eq('what a user types reaches the check cleaned', [L.cleanTerm('AI'), L.ocrNoisy(L.cleanTerm(' AI '))], ['ai', true]);
  const r = new URL(L.archiveUrl('war', w));
  eq('web reading link is the site search', r.origin + r.pathname + r.search, 'https://stanforddaily.com/?s=war');
  const bs = [L.BINS[0], WEB[0], WEB[1]];
  eq('scaled divides web rates only', L.scaled([12, 12, null], bs, 1.2).map((x) => x == null ? x : +x.toFixed(6)), [12, 10, null]);
  eq('scaled ignores a bad scale', L.scaled([12, 12], bs, 0), [12, 12]);
  eq('a scale under 1 still divides', L.scaled([12, 12], bs, 0.5), [12, 24]);
}

// --- rates & peak -------------------------------------------------------------------
eq('rate per 10k', L.rates([5, 0], [10000, 20000]), [5, 0]);
eq('missing count is null, not 0', L.rates([null, 3], [100, 100]), [null, 300]);
eq('zero total is null', L.rates([1], [0]), [null]);
// Compared with ===: JSON (and so eq) writes NaN and Infinity as null too.
eq('a count that is not a number is null, and so is a missing total', L.rates([NaN, Infinity, 1, null], [10, 10, undefined, 0]).map((x) => x === null), [true, true, true, true]);
eq('nothing searchable is null', ['!!!', '', '- -', "'", '¿?', null, undefined].map((x) => L.cleanTerm(x) === null), [true, true, true, true, true, true, true]);
eq('peak: a first bin bigger than the rest', [L.peak([5, 3]), L.peak([5]), L.peak([5, 1, 1])], [0, 0, 0]);
eq('peak is the max', L.peak([1, 5, 3]), 1);
eq('peak ties to the earliest', L.peak([2, 5, 5]), 1);
eq('peak skips nulls', L.peak([null, 2, null]), 1);
eq('no peak when all zero', L.peak([0, 0, null]), null);

// --- ticks & format -----------------------------------------------------------------
const tk = (m) => L.niceTicks(m);
eq('ticks for 47', tk(47), [0, 20, 40, 60]);
eq('ticks for 1000', tk(1000), [0, 500, 1000]);
eq('ticks for 1001', tk(1001), [0, 500, 1000, 1500]);
eq('ticks for 0.3', tk(0.3), [0, 0.1, 0.2, 0.3]);
eq('ticks for 0', tk(0), [0, 1]);
for (const m of [0.07, 3, 9.9, 47, 123, 2500, 9999]) {
  const t = tk(m);
  ok(`ticks cover ${m}`, t.at(-1) >= m && t[0] === 0 && t.length >= 3 && t.length <= 6, JSON.stringify(t));
}
eq('format big', L.fmtRate(1234.5), '1,235');
eq('format mid', L.fmtRate(12.345), '12.3');
eq('format small', L.fmtRate(1.234), '1.23');
eq('format tiny', L.fmtRate(0.01234), '0.012');
eq('format null', L.fmtRate(null), '—');
eq('format zero', L.fmtRate(0), '0');
eq('format at each edge', [100, 99.5, 10, 9.99, 1, 0.999].map(L.fmtRate), ['100', '99.5', '10.0', '9.99', '1.00', '1.0']);
eq('ticks when a quarter of the max is already round', [tk(4), tk(8), tk(20)], [[0, 1, 2, 3, 4], [0, 2, 4, 6, 8], [0, 5, 10, 15, 20]]);

// --- url state ----------------------------------------------------------------------
eq('state encodes', L.encodeState(['big game', 'axe']), '?q=big%20game,axe');
eq('state round-trips', L.decodeState(L.encodeState(['big game', "women's"])), ['big game', "women's"]);
eq('no q is null', L.decodeState('?x=1'), null);
eq('hand-edited url is cleaned', L.decodeState('?q=WAR*,%22peace%22'), ['war', 'peace']);
eq('empty state', L.encodeState([]), '');

// --- mapLimit -----------------------------------------------------------------------
{
  let inflight = 0, most = 0;
  const out = await L.mapLimit([30, 5, 20, 1, 10, 2, 8], 3, async (ms, i) => {
    inflight++; most = Math.max(most, inflight);
    await new Promise((r) => setTimeout(r, ms));
    inflight--; return i * 10;
  });
  eq('mapLimit keeps input order', out, [0, 10, 20, 30, 40, 50, 60]);
  ok('mapLimit never exceeds the limit', most <= 3, `most=${most}`);
  ok('mapLimit actually runs in parallel', most === 3, `most=${most}`);
  let threw = false;
  try { await L.mapLimit([1, 2], 2, async (x) => { if (x === 2) throw new Error('x'); return x; }); }
  catch { threw = true; }
  ok('mapLimit rejects when a call fails', threw);
}

// --- the live tail: the open period runs to today, not to the last build -------------
{
  const last = L.BINS.at(-1);
  eq('no tail on or before WEB_LAST', [L.tailPlan(L.BINS, L.WEB_LAST), L.tailPlan(L.BINS, '2026-01-01')], [null, null]);
  for (const bad of [null, undefined, '', 'today', '2026-11-1', 20261112]) eq(`no tail for a bad date ${JSON.stringify(bad)}`, L.tailPlan(L.BINS, bad), null);
  // None of those bad dates CONTAINS a date, so the regex's own anchors were unobserved. Junk
  // around one is worse than junk instead of one: without the '$' the tail runs to
  // '2026-11-12 extra' (a bin end that is not a date); without the '^' the string sorts above
  // the span and the tail silently jumps to the end of 2029.
  for (const bad of ['2026-11-12 extra', 'x2026-11-12', '12026-11-12'])
    eq(`no tail for a date with junk around it ${JSON.stringify(bad)}`, L.tailPlan(L.BINS, bad), null);
  const p = L.tailPlan(L.BINS, '2026-11-12');
  eq('tail moves the last bin to today', [p.bin.start, p.bin.end, p.bin.y0, p.bin.y1, p.bin.src], [last.start, '2026-11-12', 2025, 2026, 'web']);
  eq('tail asks only the open year', p.years.map((y) => [y.y0, y.start, y.end]), [[2026, '2026-01-01', '2026-11-12']]);
  eq('tail does not touch BINS', L.BINS.at(-1).end, L.WEB_LAST);
  const q = L.tailPlan(L.BINS, '2027-03-04');
  eq('a new year inside the bin: both open years asked', q.years.map((y) => [y.y0, y.end]), [[2026, '2026-12-31'], [2027, '2027-03-04']]);
  eq('label follows the new year', L.binLabel(q.bin), '2025–27');
  eq('2031 clamps to the bin span (a new bin needs a build)', [L.tailPlan(L.BINS, '2031-02-01').bin.end, L.tailPlan(L.BINS, '2031-02-01').bin.y1], ['2029-12-31', 2029]);
  eq('no tail if the last bin is scanned', L.tailPlan(L.BINS.slice(0, 25), '2026-11-12'), null);
  // apply: synthetic totals so the arithmetic is checked, not just echoed
  const yt = Array.from({ length: 135 }, (_, i) => 100 + i);   // 2025 -> 233, 2026 -> 234
  const tot = L.BINS.map((_, i) => 1000 + i);
  const a = L.applyTail(L.BINS, tot, yt, p, [300]);
  eq('the new year total replaces the baked one', a.yearTotals[2026 - L.YEAR0], 300);
  eq('the bin total is its years summed', a.totals.at(-1), 233 + 300);
  eq('other bins keep their totals', a.totals.slice(0, -1), tot.slice(0, -1));
  eq('the bins end today', a.bins.at(-1).end, '2026-11-12');
  eq('inputs are not mutated', [yt[2026 - L.YEAR0], tot.at(-1), L.BINS.at(-1).end], [234, 1027, L.WEB_LAST]);
  const b = L.applyTail(L.BINS, tot, yt, q, [300, 50]);
  eq('a new year grows the per-year table', [b.yearTotals.length, b.yearTotals[2027 - L.YEAR0], b.totals.at(-1)], [136, 50, 233 + 300 + 50]);
  eq('every year of the new bin has a total', L.yearBins(b.bins.at(-1)).every((y) => b.yearTotals[y.y0 - L.YEAR0] > 0), true);
  eq('fewer posts than the baked count is a bad answer', L.applyTail(L.BINS, tot, yt, p, [200]), null);
  eq('a few deleted posts are not', L.applyTail(L.BINS, tot, yt, p, [230]) != null, true);
  for (const bad of [[0], [-3], [NaN], [1.5], [], [300, 300], null, ['300']]) eq(`a bad live total ${JSON.stringify(bad)} keeps the baked run`, L.applyTail(L.BINS, tot, yt, p, bad), null);
  // A year the build never counted has a baked total of 0, and then the 0.95 floor cannot
  // fire -- the "every count is a positive integer" guard is the only thing left. The [0]
  // case above does NOT pin that guard: with a baked 234 the floor rejects 0 as well, so a
  // mutant of the guard stays green on it. These two use a baked 0, where only one guard can.
  {
    const zero = yt.slice(); zero[2026 - L.YEAR0] = 0;
    eq('a live count of 0 is rejected even where the 95% floor cannot fire', L.applyTail(L.BINS, tot, zero, p, [0]), null);
    eq('a live count of 1 is accepted there', L.applyTail(L.BINS, tot, zero, p, [1]).yearTotals[2026 - L.YEAR0], 1);
  }
  // the floor is "fewer than 95%", not "95% or fewer": at exactly 95% nothing was deleted.
  // 20 * 0.95 is exactly 19 in IEEE doubles, so this lands on the boundary, not beside it.
  {
    const twenty = yt.slice(); twenty[2026 - L.YEAR0] = 20;
    eq('20 * 0.95 is exactly 19, so this is the boundary', 20 * 0.95, 19);
    eq('exactly 95% of the baked count is accepted', L.applyTail(L.BINS, tot, twenty, p, [19]).yearTotals[2026 - L.YEAR0], 19);
    eq('a hair under 95% is not', L.applyTail(L.BINS, tot, twenty, p, [18]), null);
  }
  eq('no plan keeps the baked run', L.applyTail(L.BINS, tot, yt, null, [300]), null);
  // the identity the build holds must survive the splice, on the real shipped totals
  {
    const D0 = JSON.parse(readFileSync(fileURLToPath(new URL('data/presets.json', import.meta.url)), 'utf8'));
    const r = L.applyTail(L.BINS, D0.totals, D0.yearTotals, q, [D0.yearTotals.at(-1) + 90, 40]);
    eq('extended per-year totals still add up to each bin', r.bins.map((bn) => L.yearBins(bn).reduce((s, y) => s + r.yearTotals[y.y0 - L.YEAR0], 0)), r.totals);
  }
  eq('day label', [L.dayLabel('2026-11-12'), L.dayLabel('2027-01-01')], ['Nov 12, 2026', 'Jan 1, 2027']);
}

// --- the shipped data ---------------------------------------------------------------
const here = fileURLToPath(new URL('.', import.meta.url));
const D = JSON.parse(readFileSync(here + 'data/presets.json', 'utf8'));
// build.py cuts the bins and the per-year totals from its own copy of the dates; the page
// divides by them by position, so its bins must be the same ones, field for field.
eq('the page\'s bins are build.py\'s', L.BINS, D.bins);
eq('a year total for every year the bins cover', D.yearTotals.length, L.BINS.at(-1).y1 - L.YEAR0 + 1);
eq('the bins run to the last day fetched', [L.BINS.at(-1).end, L.WEB_LAST], [D.webLast, D.webLast]);
eq('data bins are the logic bins', D.bins, L.BINS);
ok('every bin has articles', D.totals.length === L.BINS.length && D.totals.every((t) => t > 1000), JSON.stringify(D.totals));
ok('about 695k scanned articles', Math.abs(D.totals.slice(0, 25).reduce((a, c) => a + c, 0) - 695000) < 20000);
ok('135 per-year totals', Array.isArray(D.yearTotals) && D.yearTotals.length === 135 && D.yearTotals.every((t) => t > 0));
eq('data was counted to the day the logic stops at', D.webLast, L.WEB_LAST);
{
  const rs = Object.values(D.calibration.ratios).sort((a, b) => a - b);
  const med = rs.length % 2 ? rs[(rs.length - 1) / 2] : (rs[rs.length / 2 - 1] + rs[rs.length / 2]) / 2;
  ok('at least 8 words calibrate the splice', rs.length >= 8, String(rs.length));
  ok('webScale is the median ratio', Math.abs(D.webScale - med) < 0.001, `${D.webScale} vs ${med}`);
  ok('webScale is a plausible splice (0.5-2)', D.webScale >= 0.5 && D.webScale <= 2, String(D.webScale));
}
eq('per-year totals add up to each bin', L.BINS.map((b) => L.yearBins(b).reduce((a, y) => a + D.yearTotals[y.y0 - L.YEAR0], 0)), D.totals);
ok('at least five presets', D.presets.length >= 5);
for (const p of D.presets) {
  ok(`preset ${p.id} has 1-4 terms`, p.terms.length >= 1 && p.terms.length <= L.MAX_TERMS);
  for (const t of p.terms) {
    eq(`preset term "${t}" is already clean`, L.cleanTerm(t), t);
    const c = D.counts[t];
    ok(`preset term "${t}" has a count per bin`, Array.isArray(c) && c.length === L.BINS.length &&
      c.every((n, i) => Number.isInteger(n) || (n === null && L.isWeb(L.BINS[i]) && !L.webCounts(t))));
    ok(`preset term "${t}" has web counts iff it is one word`, c.slice(25).every((n) => (n === null) === !L.webCounts(t)));
    ok(`preset term "${t}" is never more than every article`, c.every((n, i) => n == null || n <= D.totals[i]));
    ok(`preset term "${t}" is found somewhere`, c.some((n) => n > 0));
  }
}
// "coed" stems to "co" in the archive index and matches every co- word; a preset that
// does that charts the wrong word with full confidence.
ok('no preset word that the index stems into another word', !D.presets.some((p) => p.terms.includes('coed')));
// The headline example has to show the thing it claims: internet rises from ~0.
{
  const r = L.rates(D.counts.internet, D.totals);
  // OCR noise puts a stray hit or two in early bins (1 of 7,141 articles in 1892-94).
  ok('internet is ~0 before 1990 and peaks after 1995', Math.max(...r.slice(0, 20)) < 2 && L.peak(r) >= 21, JSON.stringify(r.map((x) => +x.toFixed(2))));
}
// And the web years have to show something the scans cannot: the pandemic in 2020-24.
{
  const r = L.scaled(L.rates(D.counts.pandemic, D.totals), L.BINS, D.webScale);
  const i2020 = L.BINS.findIndex((b) => b.y0 === 2020);
  ok('pandemic peaks in 2020-24', L.peak(r) === i2020, JSON.stringify(r.map((x) => x == null ? x : +x.toFixed(1))));
  ok('pandemic 2020-24 is 10x its 2015-19 rate', r[i2020] > 10 * r[i2020 - 1]);
}

// --- end-of-line labels ------------------------------------------------------------
// A stand-in font: 7px a character, about 600 12px system-ui. "sustainability" is a courses
// preset that the old 13-character cap cut to "sustainabili…" on the default view.
{
  const m7 = (t) => 7 * [...t].length;
  const desk = L.fitLabels(['climate', 'sustainability', 'energy'], m7, { max: 150 });
  eq('a 14-letter preset is shown whole', desk.texts, ['climate', 'sustainability', 'energy']);
  eq('the margin fits the widest label plus pad and gap', desk.margin, 98 + 12);
  ok('every shown label fits inside the margin', desk.texts.every((t) => m7(t) + 12 <= desk.margin));
  eq('short labels get a short margin', L.fitLabels(['war'], m7).margin, 33);
  eq('no labels: the minimum margin', L.fitLabels([], m7).margin, 24);
  const phone = L.fitLabels(['entrepreneurship', 'ai'], m7, { max: 100 });
  ok('a label too wide for a phone is shortened with "…"', phone.texts[0].endsWith('…') && phone.texts[0].length < 16, phone.texts[0]);
  ok('the shortened label fits', m7(phone.texts[0]) + 12 <= phone.margin && phone.margin <= 100, JSON.stringify(phone));
  eq('it keeps as many characters as fit', phone.texts[0], 'entrepreneu…');
  eq('a short label next to it is untouched', phone.texts[1], 'ai');
  eq('no dangling space before "…"', L.fitLabels(['big game tonight'], m7, { max: 75 }).texts[0], 'big game…');
  // The four edges of the shrink loop and the default cap. The stand-in font and the shipped
  // presets never make a label exactly as wide as the room, and never shrink one to a single
  // character, so none of these cases was reachable from m7.
  const m10 = (t) => 10 * [...t].length;
  const box = { min: 0, pad: 0, gap: 0 };
  eq('a label exactly as wide as the room is kept whole', L.fitLabels(['a'], m10, { ...box, max: 10 }).texts, ['a']);
  eq('one unit too wide, and a one-character label becomes just the ellipsis', L.fitLabels(['a'], m10, { ...box, max: 9 }).texts, ['…']);
  eq('it drops exactly one character when that is enough', L.fitLabels(['ab'], m10, { ...box, max: 11 }).texts, ['a…']);
  eq('it never shrinks a long label past one character', L.fitLabels(['sustainability'], m10, { ...box, max: 11 }).texts, ['s…']);
  eq('the default max is 120', L.fitLabels(['sustainability'], (t) => 11 * [...t].filter((c) => c !== '…').length, box).margin, 110);
  eq('no labels and no minimum: the margin is just pad and gap', L.fitLabels([], m10, { min: 0 }).margin, 12);
  // Every measure above returns a whole number of px, so Math.ceil could not be told from
  // Math.floor: a real canvas measureText does not. A label 10.4 px wide needs 11 px of margin,
  // not 10, or its last pixel column is clipped.
  eq('a fractional width is rounded UP into the margin', L.fitLabels(['a'], (t) => 10.4 * [...t].filter((c) => c !== '\u2026').length, { min: 0, pad: 0, gap: 0 }).margin, 11);

  // Every preset term on the three pages, at a desktop margin, is drawn whole.
  const here = fileURLToPath(new URL('.', import.meta.url));
  const daily = JSON.parse(readFileSync(here + 'data/presets.json', 'utf8')).presets.flatMap((p) => p.terms ?? L.parseTerms(p.q ?? ''));
  ok('the Daily presets were read', daily.length >= 10, daily.length);
  ok('no Daily preset is shortened on a desktop', L.fitLabels(daily, m7, { max: 150 }).texts.every((t) => !t.endsWith('…')));
}

// --- words the index does not keep ------------------------------------------------
// The shapes are the measured ones (2026-11-19): "the" came back as each scanned bin's exact
// total and 0 on the web; "stanford" ran 25-72% of the scans.
{
  const here = fileURLToPath(new URL('.', import.meta.url));
  const D = JSON.parse(readFileSync(here + 'data/presets.json', 'utf8'));
  const { bins, totals } = D;
  const scan = bins.map((b) => !L.isWeb(b));
  const the = totals.map((t, i) => (scan[i] ? t : 0));
  ok('"the": every scanned bin is its total, so it is ignored', L.ignoredByIndex(the, totals, bins));
  ok('the web half does not have to agree (it reads ~0)', L.ignoredByIndex(the.map((c, i) => (scan[i] ? c : 3)), totals, bins));
  const one = the.slice(); one[0] -= 1;
  ok('one scanned bin short of its total: a real word', !L.ignoredByIndex(one, totals, bins));
  const last = the.slice(); last[bins.findIndex(L.isWeb) - 1] -= 1;
  ok('the LAST scanned bin short of its total: a real word', !L.ignoredByIndex(last, totals, bins));
  ok('"stanford" at 72% is kept', !L.ignoredByIndex(totals.map((t) => Math.round(t * 0.72)), totals, bins));
  const gaps = the.map((c, i) => (i < 3 ? c : null));
  ok('three known bins at their totals are enough', L.ignoredByIndex(gaps, totals, bins));
  ok('two are not', !L.ignoredByIndex(gaps.map((c, i) => (i < 2 ? c : null)), totals, bins));
  ok('nothing known: not ignored', !L.ignoredByIndex(totals.map(() => null), totals, bins));
  ok('no counts at all: not ignored, and no throw', !L.ignoredByIndex(undefined, totals, bins));
  ok('a never-said word (all zeros) is not ignored', !L.ignoredByIndex(totals.map(() => 0), totals, bins));
  // Two boundaries the audit had accepted as unreachable, added 2026-11-20 after the
  // equivalence sweep was widened and showed both were killable, not equivalent.
  // A bin with no articles at all must be SKIPPED, not read as a count agreeing with its
  // total: with `>` relaxed to `>=`, all-zero totals start agreeing and the word is flagged.
  ok('bins with zero totals are skipped, not counted as agreement',
    !L.ignoredByIndex(bins.map(() => 0), bins.map(() => 0), bins));
  // And a total of exactly 1 is a real scanned bin: with the 0 raised to 1 it is skipped,
  // leaving fewer than three seen bins and losing the flag.
  ok('a total of exactly one is still a scanned bin',
    L.ignoredByIndex(bins.map(() => 1), bins.map(() => 1), bins));
  // The shipped presets were baked through the same search, so none of them can be flagged.
  ok('no baked preset term is flagged', Object.values(D.counts).every((c) => !L.ignoredByIndex(c, totals, bins)));
}
{
  // plotted: draw the axis only when some line rises above zero
  const z = { rates: [0, 0, null, 0] }, r = { rates: [0, null, 0.4, 0] };
  ok('plotted: nothing asked is nothing drawn', !L.plotted([]));
  ok('plotted: undefined is nothing, and no throw', !L.plotted(undefined));
  ok('plotted: a never-said word alone is not drawn', !L.plotted([z]));
  ok('plotted: all-null rates (a phrase with no counts) are not drawn', !L.plotted([{ rates: [null, null] }]));
  ok('plotted: one real line beside a zero line is drawn', L.plotted([z, r]));
  ok('plotted: the real line may come first', L.plotted([r, z]));
  ok('plotted: a single positive bin at the very end counts', L.plotted([{ rates: [0, 0, 0, 1e-6] }]));
}

// --- the "each at its peak" scale --------------------------------------------------------
{
  eq('relative: the peak is 100 and the rest scale with it', L.relative([0, 15, 30, 7.5]), [0, 50, 100, 25]);
  eq('relative: the peak may be anywhere, not only the last bin', L.relative([40, 10, 20]), [100, 25, 50]);
  eq('relative: null (a phrase after 2014) stays null', L.relative([10, 20, null]), [50, 100, null]);
  eq('relative: a never-printed word has no peak, so no line', L.relative([0, 0, 0]), [null, null, null]);
  eq('relative: all-null stays all-null', L.relative([null, null]), [null, null]);
  // the point of the scale: covid at 1,813 and divest at 93 both reach 100
  const big = L.relative([0, 1813, 232]), small = L.relative([93.2, 20, 0]);
  eq('relative: two words of very different size share one top', [Math.max(...big), Math.max(...small)], [100, 100]);
  eq('relative: does not modify its input', (() => { const a = [1, 2]; L.relative(a); return a; })(), [1, 2]);
  eq('peak ticks run 0-100', L.PEAK_TICKS, [0, 25, 50, 75, 100]);
  // URL: the default scale leaves old links byte-identical; peak rides along and round-trips
  eq('state: rate scale adds nothing', L.encodeState(['axe'], 'rate'), '?q=axe');
  eq('state: peak scale is encoded', L.encodeState(['big game', 'axe'], 'peak'), '?q=big%20game,axe&scale=peak');
  eq('state: peak with no words still says so', L.encodeState([], 'peak'), '?scale=peak');
  eq('scale decodes peak', L.decodeScale('?q=axe&scale=peak'), 'peak');
  eq('scale defaults to rate', L.decodeScale('?q=axe'), 'rate');
  eq('scale: an unknown value is the default', L.decodeScale('?scale=log'), 'rate');
  eq('scale: empty search is the default', L.decodeScale(''), 'rate');
  eq('scale: words still decode beside it', L.decodeState('?q=big%20game,axe&scale=peak'), ['big game', 'axe']);
}

// --- boundaries the round-number tests never reached (2026-11-23 mutation sweep) ---------
{
  // relative(): the guard is `max > 0`, and every existing test has a peak well above 1,
  // so `max > 1` passed all of them. A rare phrase really can peak below 1 per 10,000.
  eq('relative: a peak below 1 still scales to 100', L.relative([0.4, 0.8]), [50, 100]);
  eq('relative: a peak of exactly 1 is a peak, not "never printed"', L.relative([0.25, 1]), [25, 100]);
  eq('relative: a sub-1 peak beside a zero', L.relative([0, 0.5]), [0, 100]);
  // The all-zero case is already tested above; assert the NaN explicitly, because the old
  // JSON.stringify compare could not tell 0/0 from the null it is supposed to return.
  ok('relative: an all-zero series is null, never NaN',
     L.relative([0, 0, 0]).every((v) => v === null), JSON.stringify(L.relative([0, 0, 0])));

  // clipBins(): a five-year bin ends 4 years after it starts, never 5, or the bins overlap.
  for (const b of L.BINS) {
    const endY = +b.end.slice(0, 4);
    ok(`bin ${L.binLabel(b)} ends in its own last year`, endY === b.y1, `end ${b.end} y1 ${b.y1}`);
  }
  for (let i = 0; i + 1 < L.BINS.length; i++) {
    const a = L.BINS[i], c = L.BINS[i + 1];
    if (a.src !== c.src) continue;
    ok(`bin ${L.binLabel(a)} does not overlap ${L.binLabel(c)}`, a.end < c.start, `${a.end} vs ${c.start}`);
  }

  // clipBins() direct: the shipped FIRST/LAST never land inside the window where the bin-end
  // comparison can flip, so with BINS alone `${y + 4}` and `${y + 5}` in the CONDITION pick the
  // same branch for every bin. Feeding it a `last` that IS a five-year end exercises the
  // boundary the shipped data cannot reach. (clipBins is exported only so this can be tested.)
  {
    const b = L.clipBins('print', '1990-01-01', '1994-12-31');
    eq('clipBins: a run ending exactly on a bin end is one whole bin',
       b.map((x) => [x.start, x.end]), [['1990-01-01', '1994-12-31']]);
    const c = L.clipBins('print', '1990-01-01', '1995-06-30');
    eq('clipBins: one day past a bin end opens the next bin, clipped',
       c.map((x) => [x.start, x.end]), [['1990-01-01', '1994-12-31'], ['1995-01-01', '1995-06-30']]);
    const d = L.clipBins('web', '1992-03-04', '1999-12-31');
    eq('clipBins: a mid-bin start keeps the real first day and five-year ends after it',
       d.map((x) => [x.start, x.end, x.y0, x.y1]),
       [['1992-03-04', '1994-12-31', 1992, 1994], ['1995-01-01', '1999-12-31', 1995, 1999]]);
  }

  // tailPlan(): `last.y0 - (last.y0 % 5)` rounds the last bin down to its five-year start.
  // Every shipped bin starts on a multiple of 5, which makes `-` and `+` give the same
  // answer, so the sweep could not tell them apart. A last bin that does NOT start on a
  // multiple of 5 is reachable the moment WEB_FIRST moves, and there the two differ.
  const offBin = { y0: 2026, y1: 2026, start: '2026-01-01', end: '2026-10-25', src: 'web' };
  const off = L.tailPlan([offBin], '2030-06-01');
  eq('tailPlan clamps an off-cycle last bin to 2029, not 2031', off && off.bin.end, '2029-12-31');
  // and pin the premise itself, so this stays honest if the data moves
  ok('every bin starts on its own five-year boundary or the series start',
     L.BINS.every((b) => b.y0 % 5 === 0 || b.start === L.FIRST || b.start === L.WEB_FIRST),
     JSON.stringify(L.BINS.map((b) => b.y0)));
}

// The open period. The web's last bin runs to today, not to its 31 December, so a word
// whose highest period is that one has peaked only so far: on 2026-12-01 the default preset's
// legend said "computer · peak 2025-26" on 3,296 articles against 9,519 in 2020-24.
{
  const B = L.BINS;
  eq('only the last shipped bin is open', B.map(L.isOpen).map((o, i) => (o ? i : -1)).filter((i) => i >= 0), [B.length - 1]);
  const print = B.filter((b) => !L.isWeb(b));
  eq('print bins are closed, even the partial 2010-14 and 1892-94', [L.isOpen(print[0]), L.isOpen(print.at(-1)), print.at(-1).end], [false, false, L.LAST]);
  const full = { y0: 2025, y1: 2029, start: '2025-01-01', end: '2029-12-31', src: 'web' };
  const lastDay = { ...full, end: '2029-12-30' };
  eq('a web bin run to its 31 December is closed; one day short is open', [L.isOpen(full), L.isOpen(lastDay)], [false, true]);
  // An off-cycle web bin -- one whose first year is not a multiple of five, as WEB_FIRST's
  // bin would be if the web corpus ever began other than on a period boundary -- is closed by
  // ITS period's 31 December, not by five years from its own first year. Every shipped web
  // bin has y0 % 5 === 0 (the assertion above allows WEB_FIRST's not to), so nothing else
  // here can tell `y0 - y0 % 5 + 4` from `y0 + y0 % 5 + 4`: both read 2029 when y0 is 2025.
  const off = { y0: 2026, y1: 2028, start: '2026-01-01', end: '2030-06-01', src: 'web' };
  eq('an off-cycle web bin is closed by its period end, not five years from its own start',
    [L.isOpen(off), L.isOpen({ ...off, end: '2029-12-30' }), L.isOpen({ ...off, end: '2029-12-31' })],
    [false, true, false]);
  const plan = L.tailPlan(B, '2027-03-04');
  eq('the live tail keeps the last bin open', plan && L.isOpen(plan.bin), true);
  eq('no bin is not open', [L.isOpen(undefined), L.isOpen(null)], [false, false]);
  const three = [B[0], B.at(-2), B.at(-1)];
  eq('peakNote: closed peak, open peak, never', [
    L.peakNote([1, 5, 3], three), L.peakNote([1, 3, 5], three), L.peakNote([0, null, 0], three), L.peakNote([5, 5, 5], three)],
  [`· peak ${L.binLabel(B.at(-2))}`, `· peak ${L.binLabel(B.at(-1))} so far`, '· never', `· peak ${L.binLabel(B[0])}`]);
  eq('peakNote names the 2025- bin the way the page does', L.peakNote([0, 0, 9], three).startsWith('· peak 2025–'), true);
}

// --- the year window ("Since 1990") ----------------------------------------------------
{
  const B = L.BINS;
  const at = (y) => B.findIndex((b) => b.y0 === y);
  eq('window: all years starts at the first bin', L.windowStart(B, null), 0);
  eq('window: since 1990 starts at the 1990-94 bin', [L.windowStart(B, 1990), B[L.windowStart(B, 1990)].y0], [at(1990), 1990]);
  eq('window: since 1960 starts at 1960-64', B[L.windowStart(B, 1960)].y0, 1960);
  // 1892-94 is a partial bin; a window between boundaries starts at the next one, never before
  eq('window: an off-boundary start rounds up, not down', B[L.windowStart(B, 1991)].y0, 1995);
  eq('window: every offered window leaves 2+ points', L.FROMS.every((f) => B.length - L.windowStart(B, f) >= 2), true);
  // too late to leave a line: fall back to everything, not a one-point chart
  eq('window: one point left falls back to all', L.windowStart(B, B.at(-1).y0), 0);
  eq('window: two points left is allowed', L.windowStart(B, B.at(-2).y0), B.length - 2);
  eq('window: past the end falls back to all', L.windowStart(B, 3000), 0);
  eq('window: no bins', [L.windowStart([], 1990), L.windowStart(undefined, 1990)], [0, 0]);
  // a three-bin run, misordered values, so min/max/first cannot pass by accident
  const s3 = [[90, null, 4, 7], [3, 50, null, 2]];
  {
    // suggestFrom: series aligned to B; at(y) is the bin index starting at year y.
    const z = () => B.map(() => 0);
    const late = z(); late[at(1990)] = 3; late[B.length - 1] = 100;          // nothing before 1990
    const mid = z(); mid[at(1950)] = 40; mid[B.length - 1] = 100;            // a real 1950s life
    const old = z(); old[at(1915)] = 20; old[B.length - 2] = 100;             // 1918: a fifth of its peak
    const edge = z(); edge[at(1985)] = 5; edge[B.length - 1] = 100;           // exactly 5% before 1990
    const over = z(); over[at(1985)] = 5.01; over[B.length - 1] = 100;        // just over 5%
    const nul = late.map((r, i) => (i === at(1900) ? null : r));              // an uncounted bin
    eq('suggest: a 2020s word on all years gets 1990', L.suggestFrom(B, [late], null), 1990);
    eq('suggest: a word with a 1950s life gets no window', L.suggestFrom(B, [mid], null), null);
    const sixties = z(); sixties[at(1970)] = 50; sixties[B.length - 1] = 100;   // quiet before 1960 only
    eq('suggest: quiet before 1960 is not a squeeze (half the axis): nothing', L.suggestFrom(B, [sixties], null), null);
    eq('the 1960 window keeps more than a third of the axis (why it is never offered from all)', 3 * (B.length - at(1960)) > B.length, true);
    eq('the 1990 window keeps at most a third (why it is)', 3 * (B.length - at(1990)) <= B.length, true);
    // the squeeze bound at its edge, on synthetic runs with the windows at chosen indices
    const R9 = [1890, 1910, 1930, 1960, 1970, 1980, 1990, 2000, 2010].map((y0) => ({ y0 }));
    eq('squeeze: 3 of 9 points kept is a third: offered', L.suggestFrom(R9, [[0, 0, 0, 0, 0, 0, 1, 2, 3]], null), 1990);
    const R8 = [1890, 1910, 1960, 1970, 1980, 1990, 2000, 2010].map((y0) => ({ y0 }));
    eq('squeeze: 3 of 8 points kept is over a third: not offered', L.suggestFrom(R8, [[0, 0, 0, 0, 0, 1, 2, 3]], null), null);
    const R9b = [1890, 1900, 1910, 1920, 1930, 1940, 1960, 1990, 2000].map((y0) => ({ y0 }));
    eq('squeeze: when both windows qualify the LATER one is offered', L.suggestFrom(R9b, [[0, 0, 0, 0, 0, 0, 0.1, 2, 3]], null), 1990);
    eq('squeeze: never re-offers the current window', L.suggestFrom(R9b, [[0, 0, 0, 0, 0, 0, 0, 2, 3]], 1990), null);
    eq('suggest: no bins, nothing to window', L.suggestFrom([], [[5]], null), null);
    eq('squeeze: measured against the CURRENT window, not all years (6 of 9 drawn from 1960)', L.suggestFrom(R9, [[0, 0, 0, 0, 0, 0, 1, 2, 3]], 1960), null);
    // Two sites mutwatch reported as surviving once bin/mutate learned the arithmetic
    // operators (2026-12-11). Both are real gaps: every fixture above happens to peak
    // well above 1 and to be silent in its first bin, so neither boundary was observed.
    // `live` keeps a series with any value > 0, and a word whose whole life is fractional
    // is still a word: with `> 1` it would be filtered out and no window ever offered.
    eq('suggest: a series peaking at exactly 1 is still live (not > 1)',
       L.suggestFrom(R9, [[0, 0, 0, 0, 0, 0, 0.1, 0.5, 1]], null), 1990);
    // The quiet test reads from the FIRST bin, not the second. A loud bin at index 0 is
    // the only thing in the earlier window here, so slicing from 1 would hide it and
    // offer 1990 for a word that was loud in 1890.
    eq('suggest: a loud FIRST bin blocks the window (the slice starts at 0)',
       L.suggestFrom(R9, [[2, 0, 0, 0, 0, 0, 1, 2, 3]], null), null);
    eq('suggest: a 1918 life a fifth of the peak blocks every window', L.suggestFrom(B, [old], null), null);
    eq('suggest: exactly the share still counts as quiet', L.suggestFrom(B, [edge], null), 1990);
    eq('suggest: just over the share does not', L.suggestFrom(B, [over], null), null);
    eq('suggest: every word must be quiet, not just one', L.suggestFrom(B, [late, mid], null), null);
    eq('suggest: order of words does not matter', L.suggestFrom(B, [mid, late], null), null);
    eq('suggest: a never-found word does not block', L.suggestFrom(B, [late, z()], null), 1990);
    eq('suggest: nothing found suggests nothing', [L.suggestFrom(B, [z()], null), L.suggestFrom(B, [], null), L.suggestFrom(B, undefined, null)], [null, null, null]);
    eq('suggest: an uncounted bin is skipped, not read as 0 or a peak', L.suggestFrom(B, [nul], null), 1990);
    eq('suggest: a run with no offered window in it suggests nothing', L.suggestFrom(B.slice(0, 4), [[0, 0, 0, 9]], null), null);
    eq('suggest: already at 1990 suggests nothing', L.suggestFrom(B, [late], 1990), null);
    eq('suggest: at 1960 a 2020s word is not squeezed enough to nudge', L.suggestFrom(B, [late], 1960), null);
    eq('suggest: the peak may sit before the window (a 1950 peak, quiet after) is not hidden', L.suggestFrom(B, [(() => { const r = z(); r[at(1950)] = 100; r[B.length - 1] = 4; return r; })()], null), null);
  }
  eq('windowMax: the whole run', L.windowMax(s3, 0), 90);
  eq('windowMax: a 1940s peak does not hold the axis up', L.windowMax(s3, 1), 50);
  eq('windowMax: from index 2 on', L.windowMax(s3, 2), 7);
  eq('windowMax: nothing drawn is 0', [L.windowMax([], 0), L.windowMax([[null, null]], 0)], [0, 0]);
  // the x-axis labels: the full run keeps today's 20/40, shorter windows label more often
  const span = (f) => B.at(-1).y1 - B[L.windowStart(B, f)].y0;
  eq('yearStep: all years 20, phone 40', [L.yearStep(span(null), false), L.yearStep(span(null), true)], [20, 40]);
  eq('yearStep: since 1960 10, phone 20', [L.yearStep(span(1960), false), L.yearStep(span(1960), true)], [10, 20]);
  eq('yearStep: since 1990 5, phone 10', [L.yearStep(span(1990), false), L.yearStep(span(1990), true)], [5, 10]);
  eq('yearStep: the boundaries', [L.yearStep(80, false), L.yearStep(81, false), L.yearStep(40, true), L.yearStep(41, true)], [10, 20, 10, 20]);
  // every window shows at least three labelled years on a phone
  for (const f of L.FROMS) {
    const i0 = L.windowStart(B, f), every = L.yearStep(span(f), true);
    const n = B.filter((b, i) => i >= i0 && (b.y0 % every === 0 || i === i0)).length;
    ok(`window ${f}: 3+ year labels on a phone`, n >= 3, `got ${n}`);
  }
  // URL: the default leaves old links byte-identical; offered windows round-trip
  eq('state: no window adds nothing', L.encodeState(['axe'], 'rate', null), '?q=axe');
  eq('state: a window is encoded', L.encodeState(['covid', 'zoom'], 'rate', 1990), '?q=covid,zoom&from=1990');
  eq('state: window beside peak', L.encodeState(['axe'], 'peak', 1960), '?q=axe&scale=peak&from=1960');
  eq('state: a window not offered is dropped', L.encodeState(['axe'], 'rate', 1975), '?q=axe');
  // decodeFrom ends `?? null`, and `|| null` is indistinguishable from it ONLY because no
  // window FROMS offers is falsy (bin/mutwatch, 2026-12-02 — measured equivalent). Adding 0 as
  // a window would make the two differ and ?? the only correct one, so the fact is asserted
  // here rather than left in a comment: this reds the day someone adds a falsy window.
  eq('no offered window is falsy but present', L.FROMS.filter((f) => f != null && !f), []);
  eq('from decodes', [L.decodeFrom('?q=axe&from=1990'), L.decodeFrom('?from=1960&q=axe')], [1990, 1960]);
  eq('from: absent, unknown, junk', [L.decodeFrom('?q=axe'), L.decodeFrom('?from=1975'), L.decodeFrom('?from=abc'), L.decodeFrom('?from='), L.decodeFrom('')], [null, null, null, null, null]);
  eq('from: round-trips with the scale and words',
    [L.decodeFrom(L.encodeState(['a b'], 'peak', 1990)), L.decodeScale(L.encodeState(['a b'], 'peak', 1990)), L.decodeState(L.encodeState(['a b'], 'peak', 1990))],
    [1990, 'peak', ['a b']]);
}

// --- OCR noise index ------------------------------------------------------------------
// The shipped file, read the way the page reads it. These assertions are about DATA, so
// they pin the measured boundaries rather than restating the constants: a test whose input
// is the constant moves with a mutant that changes the constant.
{
  const NOISE = JSON.parse(readFileSync(new URL('./data/ocr-noise.json', import.meta.url)));
  const P = L.BINS.filter((b) => !L.isWeb(b));
  const at = (y0) => P.find((b) => b.y0 === y0);

  eq('the index measures every scanned bin', Object.keys(NOISE.bins).length, 25);
  eq('the index covers exactly the page’s print bins',
    P.every((b) => NOISE.bins[`${b.y0}-${b.y1}`] != null), true);
  eq('the index is built from the four pure non-words', NOISE.tokens, ['tbe', 'thc', 'tlie', 'iu']);
  // Load-bearing: the whole point of the index is to discount "ai"/"il", so it must not be
  // built out of them. If a later pass adds them back, this reds.
  eq('the index excludes the terms it exists to discount',
    ['ai', 'il'].every((t) => !NOISE.tokens.includes(t) && NOISE.excluded[t]), true);
  eq('the contaminated tokens stay excluded with a reason',
    ['aud', 'bv'].every((t) => !NOISE.tokens.includes(t) && /contaminated/.test(NOISE.excluded[t])), true);
  eq('every bin divides by a real denominator',
    Object.values(NOISE.bins).every((r) => r.total > 0 && r.hits >= 0), true);
  eq('per10k is hits/total, recomputed not trusted',
    Object.values(NOISE.bins).every((r) => Math.abs(r.per10k - (r.hits / r.total) * 10000) < 0.1), true);

  // noiseAt: null means "not known", never "clean".
  eq('noiseAt reads a measured bin', L.noiseAt(NOISE, at(2000)) > 800, true);
  // The shipped file has no web rows, so absence alone would return null and the isWeb
  // guard would never be exercised. Hand it a file that DOES carry a web bin: only the
  // guard can reject this one.
  const WEBBIN = L.BINS.find(L.isWeb);
  const WITHWEB = { ...NOISE, bins: { ...NOISE.bins, [`${WEBBIN.y0}-${WEBBIN.y1}`]: { total: 10, hits: 9, per10k: 9000 } } };
  eq('noiseAt is null for a web bin even when the file carries one',
    [L.noiseAt(NOISE, WEBBIN), L.noiseAt(WITHWEB, WEBBIN)], [null, null]);
  eq('a web bin is never noisy even when the file carries a huge rate',
    [L.isNoisyBin(WITHWEB, WEBBIN), L.noisyBins(WITHWEB, L.BINS).map(L.binLabel).includes(L.binLabel(WEBBIN))],
    [false, false]);
  eq('noiseAt is null with no file, no bins key, unknown bin, junk bin',
    [L.noiseAt(null, at(2000)), L.noiseAt({}, at(2000)),
     L.noiseAt(NOISE, { y0: 1700, y1: 1704, src: 'print' }), L.noiseAt(NOISE, null)],
    [null, null, null, null]);

  // noiseRatio needs BOTH sides; each guard gets an input only it rejects.
  eq('noiseRatio is null when the median is missing or unusable',
    [L.noiseRatio({ bins: NOISE.bins }, at(2000)),
     L.noiseRatio({ bins: NOISE.bins, median_per10k: 0 }, at(2000))], [null, null]);
  eq('noiseRatio is the bin over the median',
    Math.abs(L.noiseRatio(NOISE, at(2000)) - NOISE.bins['2000-2004'].per10k / NOISE.median_per10k) < 1e-9, true);

  // The threshold is a >=, and a boundary test must not be written in terms of noisy_at or
  // it moves with the mutant. Synthetic file, literal numbers: 3x of 100 is exactly 300.
  const SYN = { median_per10k: 100, noisy_at: 3, bins: {
    '1900-1904': { total: 10, hits: 1, per10k: 299.9 },
    '1905-1909': { total: 10, hits: 1, per10k: 300 },
    '1910-1914': { total: 10, hits: 1, per10k: 300.1 } } };
  eq('the threshold is inclusive: 299.9 out, 300 in, 300.1 in',
    [at(1900), at(1905), at(1910)].map((b) => L.isNoisyBin(SYN, b)), [false, true, true]);
  eq('isNoisyBin is false when unmeasured or the threshold is unusable',
    [L.isNoisyBin(NOISE, L.BINS.find(L.isWeb)), L.isNoisyBin(null, at(2000)),
     L.isNoisyBin({ ...NOISE, noisy_at: 0 }, at(2000))], [false, false, false]);

  // Against the live measurement: three bins clear 3x, and the 1890s pair is the part the
  // old hardcoded sentence never named.
  eq('the measured noisy bins are the 1890s pair and 2000-04',
    L.noisyBins(NOISE, P).map(L.binLabel), ['1892–94', '1895–99', '2000–04']);
  eq('the quietest periods are not flagged',
    [1985, 1990, 2010].map((y) => L.isNoisyBin(NOISE, at(y))), [false, false, false]);
  eq('noisyBins over no bins / no file is empty', [L.noisyBins(NOISE, []), L.noisyBins(null, P)], [[], []]);

  // joinLabels with THREE items, and checked in a second order: a two-element list cannot
  // tell "all but the last, then and" from a reversed or sliced variant.
  eq('joinLabels: 1, 2, 3 items', [L.joinLabels(['a']), L.joinLabels(['a', 'b']), L.joinLabels(['a', 'b', 'c'])],
    ['a', 'a and b', 'a, b and c']);
  eq('joinLabels keeps the given order', L.joinLabels(['c', 'b', 'a']), 'c, b and a');
  eq('joinLabels: empty and holes', [L.joinLabels([]), L.joinLabels(null), L.joinLabels([null, 'a'])], ['', '', 'a']);

  // ocrNote
  const note = L.ocrNote(['ai'], NOISE, P);
  eq('the note names the measured bins, not a hardcoded period',
    /1892–94, 1895–99 and 2000–04/.test(note), true);
  eq('the note gives each bin its own multiple', /9×\/4×\/5×/.test(note), true);
  eq('the note still quotes the term it is about', /“ai”/.test(note), true);
  eq('two terms are both named', /“ai”, “il”/.test(L.ocrNote(['ai', 'il'], NOISE, P)), true);
  // Fails soft: a missing index must degrade to the plain warning, never to silence and
  // never to a claim that the scans are clean.
  const bare = L.ocrNote(['ai'], null, P);
  eq('with no index the note still warns', /two-letter word also matches/.test(bare), true);
  eq('with no index the note claims nothing about which bins', /worst in|median period/.test(bare), false);
  eq('no terms, no note', [L.ocrNote([], NOISE, P), L.ocrNote(null, NOISE, P)], [null, null]);
}

/* The guards inside the OCR-noise family (2026-12-08). bin/mutwatch had seven survivors here
 * reading `same`, but the equivalence sweep never called these functions at all, so `same`
 * meant "never run", not "equivalent" -- all seven change behaviour once the sweep reaches
 * them. Each case below is an input that ONLY its mutant gets wrong; the realistic fixtures
 * above reach none of them. NOTE: eq() compares with JSON.stringify, which renders NaN as
 * `null` -- so the non-finite cases are asserted through String(), or they would pass while
 * actually returning NaN. */
{
  const pb = (y0, y1) => ({ y0, y1, start: `${y0}-01-01`, end: `${y1}-12-31`, src: 'print' });
  const B04 = pb(1900, 1904);
  const file = (over) => ({ median_per10k: 100, noisy_at: 3,
    bins: { '1900-1904': { total: 10, hits: 1, per10k: 400 } }, ...over });

  // noiseAt: typeof-number alone is not enough, because NaN and Infinity are both numbers.
  // A rate the generator could not produce must read "not known", never flow on as a value.
  for (const [label, per10k] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]])
    eq(`noiseAt rejects a ${label} rate rather than passing it on`,
      String(L.noiseAt(file({ bins: { '1900-1904': { total: 1, hits: 1, per10k } } }), B04)), 'null');

  // noiseRatio's first guard. An UNMEASURED bin against a perfectly good median must stay
  // null: dropping the guard divides null by the median and reports 0, which the page would
  // draw as "this period's scans are spotless" -- the exact opposite of "we did not measure it".
  eq('an unmeasured bin is null, not a ratio of 0',
    L.noiseRatio(file({ bins: {} }), B04), null);
  eq('an unmeasured bin is not noisy and not clean either',
    [L.noiseRatio(file({ bins: {} }), B04), L.isNoisyBin(file({ bins: {} }), B04)], [null, false]);

  // noiseRatio's `med > 0` is a positivity test, not a "greater than one" test: a median
  // below 1 is small, not unusable, and the ratio must still be computed from it.
  eq('a median between 0 and 1 is still a usable denominator',
    L.noiseRatio(file({ median_per10k: 0.5 }), B04), 800);
  eq('a median of exactly 0 is not', L.noiseRatio(file({ median_per10k: 0 }), B04), null);

  // isNoisyBin's `at > 0` likewise: a threshold of 0.5x is permissive, not unusable.
  eq('a threshold between 0 and 1 is applied, not discarded',
    [L.isNoisyBin(file({ noisy_at: 0.5 }), B04), L.isNoisyBin(file({ noisy_at: 0 }), B04)], [true, false]);

  // isNoisyBin's typeof check. '3' > 0 is true, so a threshold that arrived as a STRING
  // slips past a bare positivity test and gets compared against the ratio. The file is
  // generated, but the function is exported and its contract is the guard, not the caller.
  eq('a numeric-string threshold is refused, not compared',
    [L.isNoisyBin(file({ noisy_at: '3' }), B04), L.isNoisyBin(file({ noisy_at: true }), B04)], [false, false]);

  // binKey: a bin missing y0 or y1 has no key, so it must not be looked up at all. Only a
  // file that CARRIES the key those mutants build can tell the miss from the refusal.
  const KEYED = file({ bins: { ...file().bins,
    'null-1904': { total: 10, hits: 1, per10k: 777 },
    '1900-null': { total: 10, hits: 1, per10k: 888 } } });
  eq('a bin with no y0 or no y1 is never looked up',
    [L.noiseAt(KEYED, { y0: null, y1: 1904, src: 'print' }),
     L.noiseAt(KEYED, { y0: 1900, y1: null, src: 'print' }),
     L.noiseAt(KEYED, B04)], [null, null, 400]);
}

console.log(`${fail ? 'FAILED' : 'ok'}: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
