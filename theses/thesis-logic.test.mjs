// node site/theses/thesis-logic.test.mjs — every pure function the theses page depends
// on, plus the shipped data checked against the logic that reads it. Exit 1 on any failure.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as L from './thesis-logic.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass++; else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);
const hits = (term, title) => { const re = L.matcher(term); return !!re && re.test(L.fold(title)); };

// --- fold and terms -------------------------------------------------------------------
eq('fold: accents, case, curly quotes', L.fold('Émile’s ÉCOLE'), "emile's ecole");
eq('cleanTerm keeps a phrase', L.cleanTerm('  Deep   Learning '), 'deep learning');
eq('cleanTerm drops operators', L.cleanTerm('neural (net)'), 'neural net');
eq('cleanTerm keeps a trailing star', L.cleanTerm('Neur*'), 'neur*');
eq('cleanTerm: a star mid-word is a space', L.cleanTerm('ne*ur'), 'ne ur');
eq('cleanTerm refuses a 2-letter prefix', L.cleanTerm('ab*'), null);
eq('cleanTerm refuses a phrase prefix', L.cleanTerm('deep lea*'), null);
eq('cleanTerm refuses punctuation only', L.cleanTerm('--**'), null);
eq('parseTerms dedupes, cleans, caps at 4', L.parseTerms('a, B ,a, c, d, e'), ['a', 'b', 'c', 'd']);
eq('parseTerms skips empties', L.parseTerms(',, neural ,'), ['neural']);

// --- matching -------------------------------------------------------------------------
ok('whole word', hits('art', 'The art of war'));
ok('not inside a word', !hits('art', 'A party in the department'));
ok('a word matches its plural', hits('network', 'Neural networks for vision'));
ok('a word matches -es', hits('class', 'Equivalence classes of knots'));
ok('a plural does not reach further', !hits('network', 'Networking in rural India'));
ok('a phrase matches as typed', hits('deep learning', 'Deep learning for proteins'));
ok('a phrase across a hyphen', hits('deep learning', 'Deep-learning methods'));
ok('a phrase does not match its words apart', !hits('deep learning', 'Learning deep structure'));
ok('a prefix matches longer words', hits('neur*', 'Neuroscience of memory'));
ok('a prefix is anchored at a word start', !hits('neur*', 'Aneurysm repair'));
ok('accents fold on both sides', hits('ecole', "L'École normale"));
ok('a digit term', hits('1968', 'Students in 1968'));
ok('regex characters are literal', L.matcher('c++') ? !hits('c++', 'cccc') : true);
eq('a term with nothing searchable has no matcher', L.matcher('***'), null);

// --- bins -----------------------------------------------------------------------------
{
  const bs = L.bins(1893, 2026);
  eq('first bin clipped to the first year', L.binLabel(bs[0]), '1893–94');
  eq('last bin clipped to the last year', L.binLabel(bs.at(-1)), '2025–26');
  eq('28 bins from 1893 to 2026 (1890s clipped)', bs.length, 28);
  let tiles = bs.every((b, i) => i === 0 || b.y0 === bs[i - 1].y1 + 1);
  ok('bins tile the years with no gap or overlap', tiles);
  eq('binOf finds a middle year', L.bins(1893, 2026)[L.binOf(bs, 1952)].y0, 1950);
  eq('binOf outside the span is -1', [L.binOf(bs, 1892), L.binOf(bs, 2027)], [-1, -1]);
  // the edge a `y < last` slip drops: a last year that starts a bin of its own
  // an open last bin: clipped short of its five years by the fetch year
  {
    const b = L.bins(2000, 2026);
    ok('a last bin cut short is open', L.isOpenBin(b, b.length - 1));
    ok('a full bin before it is not', !L.isOpenBin(b, b.length - 2));
    ok('a clipped FIRST bin is not open', !L.isOpenBin(L.bins(1893, 1910), 0));
    const full = L.bins(2000, 2024);
    ok('a last bin that runs its five years is not open', !L.isOpenBin(full, full.length - 1));
    eq('a peak in the open bin reads so far', L.peakNote([1, 2, 5], [3, 4, 9], b.slice(-3)), '· peak 2025–26 so far · 16 titles');
    eq('a peak in a closed bin does not', L.peakNote([1, 5, 2], [3, 9, 4], b.slice(-3)), '· peak 2020–24 · 16 titles');
    eq('a word never used is never', L.peakNote([0, 0, null], [0, 0, 0], b.slice(-3)), '· never');
  }
  eq('a last year on a bin boundary gets its own bin', L.bins(1950, 1955).map(L.binLabel), ['1950–54', '1955']);
  eq('a one-year bin is labelled by its year', L.binLabel({ y0: 2026, y1: 2026 }), '2026');
}

// --- rows, totals, counts, rates ------------------------------------------------------
{
  const tsv = [
    '1950\t0\ta1\tNeural nets', '1951\t1\ta2\tThe art of war', '1952\t0\ta3\tNetworks of neurons',
    '1956\t1\ta4\tDeep learning', '1956\t-1\ta5\tUntitled study', 'bad line', '1957\tx\ta6\tNo dept',
    '', '1958\t0\ta7\tTabs\tin title',
  ].join('\n');
  const { rows, bad } = L.parseRows(tsv);
  eq('parseRows keeps good lines', rows.map((r) => r.id), ['a1', 'a2', 'a3', 'a4', 'a5', 'a7']);
  eq('parseRows counts the bad ones', bad, 2);
  eq('a tab inside a title survives', rows.at(-1).title, 'Tabs\tin title');
  const bs = L.bins(1950, 1958);
  eq('totals per bin, all departments', L.totals(rows, bs), [3, 3]);
  eq('totals for one department', L.totals(rows, bs, 0), [2, 1]);
  eq('counts per bin', L.counts(rows, bs, 'neur*'), [2, 0]);
  eq('counts respect the department', L.counts(rows, bs, 'learning', 0), [0, 0]);
  eq('counts for a phrase', L.counts(rows, bs, 'deep learning'), [0, 1]);
  eq('rates per 1,000 titles', L.rates([1, 0], [4, 2]), [250, 0]);
  eq('a bin with no titles is null, not 0', L.rates([0, 0], [0, 5]), [null, 0]);
  eq('examples newest first', L.examples(rows, bs, 0, 'neur*').map((r) => r.id), ['a3', 'a1']);
  eq('examples cap at n', L.examples(rows, bs, 0, 'neur*', -1, 1).map((r) => r.id), ['a3']);
  eq('examples respect the department', L.examples(rows, bs, 1, 'deep learning', 0), []);
}

eq('shortDept drops "Department of"', L.shortDept('Department of Physics'), 'Physics');
eq('shortDept keeps other names', L.shortDept('School of Education'), 'School of Education');

// --- URL state ------------------------------------------------------------------------
{
  const depts = ['Department of Physics', 'School of Education'];
  const s = L.encodeState(['neural', 'deep learning'], 'School of Education');
  eq('state round-trips terms and department', L.decodeState(s, depts), { terms: ['neural', 'deep learning'], dept: 1, scale: 'rate', from: null });
  // "Each at its peak" rides in the link, so a shared chart opens on the scale it was sent in.
  const sp = L.encodeState(['neural'], 'Department of Physics', 'peak');
  eq('a peak-scale link round-trips', L.decodeState(sp, depts), { terms: ['neural'], dept: 0, scale: 'peak', from: null });
  // The year window rides in the link too, and only a window the page offers.
  const sf = L.encodeState(['internet'], '', 'rate', 1990);
  eq('a year-window link says from=1990', sf, '?q=internet&from=1990');
  eq('a year-window link round-trips', L.decodeState(sf, depts), { terms: ['internet'], dept: -1, scale: 'rate', from: 1990 });
  eq('all of it, peak and window, round-trips', L.decodeState(L.encodeState(['x'], 'School of Education', 'peak', 1960), depts),
    { terms: ['x'], dept: 1, scale: 'peak', from: 1960 });
  eq('every year stays out of the link', L.encodeState(['x'], '', 'rate', null), '?q=x');
  eq('a window the page does not offer is not written', L.encodeState(['x'], '', 'rate', 1975), '?q=x');
  eq('a window the page does not offer reads as every year', L.decodeState('?q=x&from=1975', depts).from, null);
  eq('an empty from reads as every year', L.decodeState('?q=x&from=', depts).from, null);
  eq('the default scale stays out of the link', L.encodeState(['neural'], '', 'rate'), '?q=neural');
  eq('a peak link without words still says so', L.encodeState([], '', 'peak'), '?scale=peak');
  eq('an unknown scale reads as the rate', L.decodeState('?q=x&scale=log', depts).scale, 'rate');
  eq('no state is empty', L.encodeState([], ''), '');
  eq('an unknown department is dropped', L.decodeState('?q=x&d=Nope', depts).dept, -1);
  eq('no q is null terms', L.decodeState('', depts).terms, null);
  eq('a hand-edited q is cleaned', L.decodeState('?q=Neur*,(war)', depts).terms, ['neur*', 'war']);
  // A link shared before build.py merged a department's spellings names the old string.
  const al = { 'Education School': 'School of Education', 'Gone Dept': 'Department of Nothing' };
  eq('a merged-away spelling opens the department it joined', L.decodeState('?q=x&d=Education+School', depts, al).dept, 1);
  eq('the merged name itself still opens directly', L.decodeState('?q=x&d=School+of+Education', depts, al).dept, 1);
  eq('an alias to a name not shipped is dropped', L.decodeState('?q=x&d=Gone+Dept', depts, al).dept, -1);
  eq('an inherited key is not an alias', L.decodeState('?q=x&d=toString', depts, al).dept, -1);
}

// --- shared helpers really are the Daily page's ---------------------------------------
{
  const D = await import('../ngram-logic.js');
  ok('niceTicks is shared, not copied', L.niceTicks === D.niceTicks);
  ok('fmtRate is shared, not copied', L.fmtRate === D.fmtRate);
  ok('relative is shared, not copied', L.relative === D.relative);
  eq('PEAK_TICKS run 0-100', L.PEAK_TICKS, [0, 25, 50, 75, 100]);
}

// --- where it is used most ----------------------------------------------------------
{
  const bs = L.bins(1950, 2009);
  const R = (year, dept, title) => ({ year, dept, id: `${year}${dept}${title}`, title, f: L.fold(title) });
  // Five departments, deliberately out of rank order in the rows: 7 x4, 2 x3, 5 x3 (a tie
  // with 2), 9 x2, 4 x1. Theses with no department (-1) are commonest of all, and one 1940
  // title falls outside the bins.
  const rows = [
    R(1950, 4, 'Neural nets'), R(1951, 5, 'Neural a'), R(1952, 7, 'Neural b'), R(1953, 2, 'Neural c'),
    R(1960, 9, 'Neural d'), R(1961, 7, 'Neural e'), R(1962, 5, 'Neural f'), R(1970, -1, 'Neural g'),
    R(1971, -1, 'Neural h'), R(1972, -1, 'Neural i'), R(1973, -1, 'Neural j'), R(1974, -1, 'Neural k'),
    R(1990, 2, 'Neural l'), R(1991, 7, 'Neural m'), R(1992, 9, 'Neural n'), R(1993, 5, 'Neural o'),
    R(2000, 2, 'Neural p'), R(2001, 7, 'Neural q'), R(2002, 3, 'Unrelated title'), R(1940, 3, 'Neural r'),
  ];
  const w = (rs, i0 = 0, n = 5, min = 1) => L.whereUsed(rs, bs, 'neural', i0, n, min).map((d) => [d.dept, d.n]);
  eq('where: most first, a tie by department index', w(rows), [[7, 4], [2, 3], [5, 3], [9, 2], [4, 1]]);
  eq('where: the same rows in reverse give the same ranking', w([...rows].reverse()), [[7, 4], [2, 3], [5, 3], [9, 2], [4, 1]]);
  eq('where: the tie is ordered both ways round', w(rows.filter((r) => r.dept === 5 || r.dept === 2).reverse()), [[2, 3], [5, 3]]);
  eq('where: at most n', w(rows, 0, 2), [[7, 4], [2, 3]]);
  eq('where: min drops the rare ones, keeps the one AT min', w(rows, 0, 5, 3), [[7, 4], [2, 3], [5, 3]]);
  eq('where: the default min is WHERE_MIN', L.whereUsed(rows, bs, 'neural').map((d) => d.n).every((n) => n >= L.WHERE_MIN), true);
  eq('where: WHERE_MIN is 3', L.WHERE_MIN, 3);
  // i0 = 8 is the bin 1990-94: only the 1990s and 2000s rows count.
  eq('where: the year window starts at bin i0', w(rows, 8), [[2, 2], [7, 2], [5, 1], [9, 1]]);
  eq('where: the window runs to the last bin', w(rows, 10), [[2, 1], [7, 1]]);
  eq('where: a word nobody used', w(rows.filter((r) => r.dept === 3)), []);
  eq('where: no matcher, no ranking', L.whereUsed(rows, bs, '***'), []);
  eq('where: a bin past the end', L.whereUsed(rows, bs, 'neural', 99), []);
}

// --- x-axis year labels ---------------------------------------------------------------
{
  const yrs = (bs, i0, every) => L.axisBins(bs, i0, every).map((i) => bs[i].y0 - (bs[i].y0 % 5));
  const th = L.bins(1910, 2026);
  // The phone chart of every year: 1910 sat 10 years from 1920 under a 40-year step.
  eq('axis: a window start too close to the next label is dropped', yrs(th, 0, 40), [1920, 1960, 2000]);
  eq('axis: half a step away is far enough', yrs(th, 0, 20), [1910, 1920, 1940, 1960, 1980, 2000, 2020]);
  eq('axis: a round window start is labelled once', yrs(th, 10, 20), [1960, 1980, 2000, 2020]);
  eq('axis: an unround start well clear is kept', yrs(L.bins(1892, 2026), 0, 40), [1890, 1920, 1960, 2000]);
  eq('axis: a start just under half a step is dropped', yrs(L.bins(1905, 2026), 0, 40), [1920, 1960, 2000]);
  eq('axis: the gap is measured from the start\'s round year', yrs(L.bins(1903, 2026), 0, 40), [1900, 1920, 1960, 2000]);
  eq('axis: a start exactly half a step away is kept', yrs(L.bins(1900, 2026), 0, 40), [1900, 1920, 1960, 2000]);
  eq('axis: the clipped first bin labels by its round year', yrs(L.bins(1903, 1960), 0, 10), [1900, 1910, 1920, 1930, 1940, 1950, 1960]);
}

// --- the shipped data, read the way the page reads it ---------------------------------
const dir = fileURLToPath(new URL('./data/', import.meta.url));
if (existsSync(dir + 'theses.tsv')) {
  const meta = JSON.parse(readFileSync(dir + 'meta.json', 'utf8'));
  const { rows, bad } = L.parseRows(readFileSync(dir + 'theses.tsv', 'utf8'));
  eq('shipped rows all parse', bad, 0);
  eq('row count matches meta', rows.length, meta.count);
  ok('at least 55,000 theses shipped', rows.length >= 55000, `got ${rows.length}`);
  ok('rows sorted by year', rows.every((r, i) => i === 0 || r.year >= rows[i - 1].year));
  eq('first and last year match meta', [rows[0].year, rows.at(-1).year], [meta.first, meta.last]);
  ok('ids are unique', new Set(rows.map((r) => r.id)).size === rows.length);
  ok('every department index is in range', rows.every((r) => r.dept >= -1 && r.dept < meta.depts.length));
  // build.py CATALOGUE_TAG: [electronic resource] once charted "electronic" at 52x in 2010-19
  const tagged = rows.filter((r) => /\[(electronic resource|microform|sic)\]/i.test(r.title));
  eq('no cataloguer tag is left in a title', tagged.length, 0);
  // Departments come from a second fetch pass; when it has run, most rows must carry one.
  if (meta.depts.length) {
    const share = rows.filter((r) => r.dept >= 0).length / rows.length;
    ok('most theses carry a department', share > 0.5, `share ${share.toFixed(3)}`);
    ok('the menu offers only departments with minDept+ theses', meta.menu.every((k) => meta.deptCounts[k] >= meta.minDept));
    ok('the menu offers every such department', meta.menu.length === meta.deptCounts.filter((n) => n >= meta.minDept).length);
    const names = meta.menu.map((k) => L.shortDept(meta.depts[k]).toLowerCase());
    ok('the menu is sorted by short name', names.every((n, i) => i === 0 || names[i - 1] <= n), names.slice(0, 5).join(' | '));
    ok('Physics is in the menu by its short name', names.includes('physics'));
    eq('department counts match the rows', meta.deptCounts, meta.depts.map((_, k) => rows.filter((r) => r.dept === k).length));
    // build.py spelling(): names that differ only by the 'Department (of)' affix, '&' for
    // 'and', case or spacing are one department, and shipping two split its menu entry and
    // its count ('English' 1,429 beside 'English Department' 123 until 2026-12-10).
    const spelling = (d) => L.shortDept(d).replace(/\s+Department$/, '').replace(/&/g, ' and ').split(/\s+/).filter(Boolean).join(' ').toLowerCase();
    const byKey = new Map();
    for (const d of meta.depts) byKey.set(spelling(d), [...(byKey.get(spelling(d)) || []), d]);
    const split = [...byKey.values()].filter((v) => v.length > 1);
    ok('no department is shipped under two spellings', split.length === 0, JSON.stringify(split.slice(0, 3)));
    const aliases = meta.aliases || {};
    ok('every alias points at a shipped department', Object.values(aliases).every((d) => meta.depts.includes(d)));
    ok('no alias is itself still shipped', Object.keys(aliases).every((d) => !meta.depts.includes(d)));
    ok('every alias is the same spelling as its department', Object.entries(aliases).every(([a, d]) => spelling(a) === spelling(d)));
    const en = meta.depts.indexOf('Department of English');
    eq('English holds its English Department theses too', en >= 0 ? meta.deptCounts[en] : -1, 1552);
    eq('an old English Department link opens English', L.decodeState('?q=x&d=English+Department', meta.depts, aliases).dept, en);
  }
  const bs = L.bins(meta.chartFirst, meta.last);
  const tot = L.totals(rows, bs);
  eq('bin totals plus the uncharted early years add up to every row', tot.reduce((a, b) => a + b, 0) + meta.before, rows.length);
  eq('meta.before counts the rows before the chart', rows.filter((r) => r.year < meta.chartFirst).length, meta.before);
  // every charted bin but the running last one is dense enough that one title is not a trend
  ok(`every full charted bin holds ${meta.minBin}+ theses`, tot.slice(0, -1).every((n) => n >= meta.minBin), JSON.stringify(tot));
  ok('the bin before the chart is too thin to chart', L.totals(rows, L.bins(meta.chartFirst - 5, meta.chartFirst - 1))[0] < meta.minBin);
  // "Where it is used most" recounts the shipped rows another way: per department by hand.
  if (meta.depts.length) {
    const ee = meta.depts.indexOf('Department of Electrical Engineering');
    const top = L.whereUsed(rows, bs, 'computer*');
    eq('where: computer* is used most in Electrical Engineering', top[0] && top[0].dept, ee);
    const re = L.matcher('computer*');
    eq('where: its count is the hand recount', top[0] && top[0].n,
      rows.filter((x) => x.dept === ee && x.year >= meta.chartFirst && re.test(x.f)).length);
    ok('where: never more than five, never under WHERE_MIN', ['war', 'women', 'dna', 'climate'].every((t) => {
      const d = L.whereUsed(rows, bs, t); return d.length >= 1 && d.length <= 5 && d.every((x) => x.n >= L.WHERE_MIN);
    }));
  }
  // Anti-vacuity: words whose history is known must move the way history says, so a
  // matcher that matches nothing (or everything) cannot pass.
  const r = (t) => L.rates(L.counts(rows, bs, t), tot);
  const at = (rs, y) => rs[L.binOf(bs, y)];
  const comp = r('computer*');
  ok('"computer*" is rarer in 1950-54 than in 1990-94', (at(comp, 1950) ?? 0) < at(comp, 1990), `${at(comp, 1950)} vs ${at(comp, 1990)}`);
  const ml = r('machine learning');
  ok('"machine learning" is far commoner in 2020-24 than 1990-94', at(ml, 2020) > 5 * (at(ml, 1990) || 0.01), `${at(ml, 1990)} vs ${at(ml, 2020)}`);
  ok('no ordinary word matches every title', at(r('the'), 2000) < 900);
  // The reason the peak scale exists here: in "Computers arrive", "internet" peaks near a
  // quarter of computer*'s height and drew as a flat line along the axis. On the peak scale
  // every preset word that was ever used tops out at exactly 100%, and nowhere above it.
  for (const p of meta.presets) {
    for (const t of p.terms) {
      const rel = L.relative(r(t));
      const top = Math.max(...rel.filter((v) => v != null));
      ok(`preset "${p.label}": "${t}" peaks at 100% on the peak scale`, Math.abs(top - 100) < 1e-9, `top ${top}`);
    }
  }
  {
    const [c, i] = [r('computer*'), r('internet')];
    const cm = Math.max(...c.filter((v) => v != null)), im = Math.max(...i.filter((v) => v != null));
    ok('"internet" is under half of computer*\'s height on the rate scale (else the peak scale is moot)', im < cm / 2, `${im} vs ${cm}`);
  }
  // The year window on the shipped bins: "Since 1990" starts at the 1990-94 bin, and it is
  // why the window exists here -- computer*'s 1970s peak no longer sets the y-axis, so
  // the axis tops out near 11 instead of 20 and "internet" and "software" nearly double.
  for (const f of L.FROMS.filter((v) => v != null)) {
    const i0 = L.windowStart(bs, f);
    eq(`"Since ${f}" starts at the ${f} bin`, bs[i0].y0, f);
    ok(`"Since ${f}" leaves several points to draw`, bs.length - i0 >= 3, `${bs.length - i0}`);
  }
  {
    const pre = meta.presets.find((p) => p.terms.includes('internet'));
    const series = pre.terms.map(r);
    const all = L.windowMax(series, 0), since = L.windowMax(series, L.windowStart(bs, 1990));
    ok(`"${pre.label}" since 1990 has its own, lower y-axis`, since > 0 && since < 0.6 * all, `${since} vs ${all}`);
    ok('the window max is the max of the window', since === Math.max(...series.flatMap((v) => v.slice(L.windowStart(bs, 1990)).filter((x) => x != null))));
  }
  // The open last bin on the shipped data: "climate" peaks in the still-filling 2025-26
  // and must say "so far"; computer*'s 1970s peak must not.
  ok('the shipped last bin is open (fetched mid-period)', L.isOpenBin(bs, bs.length - 1), L.binLabel(bs.at(-1)));
  ok('"climate" peaks so far, in the open bin', / so far /.test(L.peakNote(r('climate'), L.counts(rows, bs, 'climate'), bs)), L.peakNote(r('climate'), L.counts(rows, bs, 'climate'), bs));
  ok('"computer*" peaks in a closed bin', !/so far/.test(L.peakNote(r('computer*'), L.counts(rows, bs, 'computer*'), bs)));
  for (const p of meta.presets) {
    ok(`preset "${p.label}" terms are already clean`, p.terms.every((t) => L.cleanTerm(t) === t), JSON.stringify(p.terms));
    ok(`preset "${p.label}" is found`, p.terms.every((t) => L.counts(rows, bs, t).some((c) => c > 0)));
  }
} else {
  console.log('SKIP shipped-data checks: no data/theses.tsv yet');
  fail++;
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
