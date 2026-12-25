// Carries the names of one build of the bundle to the next. The builds are lined up unit by unit, and every name goes
// to what the new build calls the same thing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alignTokens, alignUnits, likeness, nameVotes, shapeOf, tokenize } from './align.mjs';
import { readBundle, renameMaps, sourceIds } from './import.mjs';
import { takenNames } from './names.mjs';
import { vendorScript } from './release.mjs';

const TABLE_MIN_ENTRIES = 50;
const MAX_ALIGN_CELLS = 40000;
const SHAPE_WEIGHT = 0.4;
const REFS_WEIGHT = 0.6;
const NO_REFS = 0.5;
const LEAST_KINSHIP = 0.4;

const tally = (shapes) => shapes.reduce((map, shape) => map.set(shape, (map.get(shape) ?? 0) + 1), new Map());
const uniquePairs = (before, after, pairs) => {
  const [oldCount, newCount] = [tally(before.shapes), tally(after.shapes)];
  return pairs.filter(([a, b, same]) => same && oldCount.get(before.shapes[a]) === 1 && newCount.get(after.shapes[b]) === 1)
    .map(([a, b]) => [before.bundle.units[a].declared, after.bundle.units[b].declared]);
};

const partShapes = ({ bundle, tokens }, index) => {
  const { start, parts } = bundle.units[index];
  return parts.map((part) => [part.name, shapeOf(tokens[index].filter((t) => t.start >= part.start - start && t.end <= part.end - start))]);
};

// What two versions of a unit declare, paired by what it looks like, the most alike first; what is left over in units
// of the same size pairs in order.
function alikeParts(olds, news) {
  const scored = olds.flatMap(([name, shape], i) => news.map(([to, other], j) => ({ name, to, score: likeness(shape, other), apart: Math.abs(i - j) })));
  const found = new Map();
  const taken = new Set();
  for (const { name, to, score } of scored.sort((p, q) => q.score - p.score || p.apart - q.apart)) {
    if (score < LEAST_KINSHIP || found.has(name) || taken.has(to)) continue;
    found.set(name, to);
    taken.add(to);
  }
  if (olds.length === news.length) {
    olds.forEach(([name], i) => {
      if (!found.has(name) && !taken.has(news[i][0])) found.set(name, news[i][0]);
    });
  }
  return found;
}

// The names of the old build mapped onto the new one, strongest evidence first: units whose shape occurs once in
// both builds, the classes the message table anchors, how a name is used inside units that did not change, then
// the declarations of every paired unit in order. A new variable takes the first name offered to it.
function carriedNames(before, after, pairs, oldMaps, names, classes = new Map(), fallback = true) {
  const source = (name) => (fallback ? oldMaps.bindings.get(name) : names.classes?.[name]?.name ?? names.bindings?.[name]);
  const votes = nameVotes(pairs, before.tokens, after.tokens);
  const next = { classes: {}, bindings: {}, members: {}, ids: {} };
  const named = new Set();
  const given = new Set();
  const assign = (vendor, old) => {
    const [name, entry] = [source(old), names.classes?.[old]];
    if (!vendor || !name || named.has(vendor) || given.has(name)) return;
    named.add(vendor);
    given.add(name);
    if (entry) next.classes[vendor] = { ...entry, name };
    else next.bindings[vendor] = name;
  };
  for (const [oldDeclared, newDeclared] of uniquePairs(before, after, pairs)) {
    if (oldDeclared.length === newDeclared.length) oldDeclared.forEach((name, i) => assign(newDeclared[i], name));
  }
  for (const [old, vendor] of classes) assign(vendor, old);
  const declaredBefore = new Set(before.bundle.units.flatMap((u) => u.declared));
  const declaredAfter = new Set(after.bundle.units.flatMap((u) => u.declared));
  for (const [old, vote] of usageVotes(before, after, pairs)) {
    if (vote.to && declaredBefore.has(old) && declaredAfter.has(vote.to)) assign(vote.to, old);
  }
  for (const [a, b, same] of pairs) {
    const [oldUnit, newUnit] = [before.bundle.units[a], after.bundle.units[b]];
    if (same) oldUnit.declared.forEach((name, i) => assign(newUnit.declared[i], name));
    else for (const [name, to] of alikeParts(partShapes(before, a), partShapes(after, b))) assign(to, name);
  }
  const conflicts = [];
  const carry = (map, target, known) => {
    const used = new Map();
    const strongestFirst = [...map].sort(([a, x], [b, y]) => y.sure - x.sure || Boolean(known?.[b]) - Boolean(known?.[a]) || y.votes - x.votes);
    for (const [old, vote] of strongestFirst) {
      if (!fallback && !known?.[old]) continue;
      if (used.has(vote.to)) {
        const other = used.get(vote.to);
        const even = map.get(other).sure === vote.sure && known?.[old] && known?.[other] && known[old] !== known[other];
        if (even) conflicts.push(`${known[old]} and ${known[other]} both became ${vote.to}`);
        continue;
      }
      used.set(vote.to, old);
      target[vote.to] = known?.[old] ?? old;
    }
  };
  for (const [a, b, same] of pairs) {
    const [oldUnit, newUnit] = [before.bundle.units[a], after.bundle.units[b]];
    const known = names.privates?.[oldUnit.binding];
    if (!known || !newUnit.binding) continue;
    const [oldTokens, newTokens] = [before.tokens[a], after.tokens[b]];
    const lined = same ? oldTokens.map((_, i) => [i, i]) : alignTokens(oldTokens, newTokens);
    const map = {};
    for (const [i, j] of lined) {
      const [from, to] = [oldTokens[i], newTokens[j]];
      if (from.kind === 'private' && to?.kind === 'private' && known[from.value]) map[to.value] = known[from.value];
    }
    if (Object.keys(map).length) (next.privates ??= {})[newUnit.binding] = map;
  }
  carry(votes.member, next.members, names.members);
  carry(votes.id, next.ids, names.ids);
  return { next, conflicts };
}

export const load = (source) => {
  const bundle = readBundle(source);
  const tokens = bundle.units.map((u) => tokenize(source.slice(u.start, u.end)));
  return { source, bundle, tokens, shapes: tokens.map(shapeOf) };
};

const TABLE = (tokens) => tokens.filter((t) => t.shape === '.composers').length > TABLE_MIN_ENTRIES;

// In every unit that did not change, each outside variable it uses votes for the variable at the same place in the
// new build. A name carries when one candidate has more than twice the votes of the next.
function usageVotes(before, after, pairs) {
  const tally = new Map();
  for (const [a, b, same] of pairs) {
    if (!same) continue;
    const own = before.bundle.units[a].locals;
    const [oldTokens, newTokens] = [before.tokens[a], after.tokens[b]];
    for (let i = 0; i < oldTokens.length; i++) {
      const { kind, value } = oldTokens[i];
      if (kind !== 'variable' || own.has(value)) continue;
      const votes = tally.get(value) ?? tally.set(value, new Map()).get(value);
      votes.set(newTokens[i].value, (votes.get(newTokens[i].value) ?? 0) + 1);
    }
  }
  return new Map([...tally].map(([v, votes]) => {
    const ranked = [...votes].sort((first, second) => second[1] - first[1]);
    return [v, { to: ranked.length === 1 || ranked[0][1] > 2 * ranked[1][1] ? ranked[0][0] : null, votes: ranked[0][1] }];
  }));
}

// The order-keeping pairing of n old and m new items with the largest total score, counting only pairs that score at
// least `least` (a weighted longest common subsequence). Too large a grid pairs nothing.
function bestInOrder(n, m, score, least) {
  if (!n || !m || n * m > MAX_ALIGN_CELLS) return [];
  const value = Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => score(i, j)));
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], value[i][j] >= least ? best[i + 1][j + 1] + value[i][j] : 0);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (value[i][j] >= least && best[i][j] === best[i + 1][j + 1] + value[i][j]) out.push([i++, j++]);
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

// The unit pairs with the anchored matches put in, replacing any pair that used one of their units.
function withAnchors(pairs, matches) {
  const known = new Set(pairs.filter(([x, y]) => matches.some(([a, b]) => a === x && b === y)).map(([x]) => x));
  const fresh = matches.filter(([a]) => !known.has(a));
  if (!fresh.length) return pairs;
  const [olds, news] = [new Set(fresh.map(([a]) => a)), new Set(fresh.map(([, b]) => b))];
  return [...pairs.filter(([x, y]) => !olds.has(x) && !news.has(y)), ...fresh.map(([a, b]) => [a, b, false])].sort((p, q) => p[0] - q[0]);
}

const ENTRY = /this\.(events|composers)\[[^\]]+\]\s*=\s*([\w$]+)/g;

function tableOrder(load) {
  const at = load.tokens.findIndex(TABLE);
  if (at < 0) return [];
  const unit = load.bundle.units[at];
  return [...load.source.slice(unit.start, unit.end).matchAll(ENTRY)].map((m) => `${m[1]}:${m[2]}`);
}

// Pairs the classes the message table names: both builds register them in the same order, so known entries anchor
// the tables and the entries between two anchors pair in order, or by kinship when the gaps differ in length.
function anchored(before, after, pairs) {
  const unitOf = (load) => new Map(load.bundle.units.flatMap((u, i) => u.declared.map((v) => [v, i])));
  const [oldUnit, newUnit] = [unitOf(before), unitOf(after)];
  const matches = [];
  const classes = new Map();
  const table = [before.tokens.findIndex(TABLE), after.tokens.findIndex(TABLE)];
  if (table[0] < 0 || table[1] < 0) return { matches, classes };
  matches.push(table);
  const known = new Map();
  for (const [oldDeclared, newDeclared] of uniquePairs(before, after, pairs)) {
    if (oldDeclared.length === newDeclared.length) oldDeclared.forEach((v, i) => known.set(v, newDeclared[i]));
  }
  const weak = new Map(known);
  for (const [a, b] of pairs) {
    const [oldDeclared, newDeclared] = [before.bundle.units[a].declared, after.bundle.units[b].declared];
    if (oldDeclared.length === newDeclared.length) oldDeclared.forEach((v, i) => weak.has(v) || weak.set(v, newDeclared[i]));
  }
  const usage = usageVotes(before, after, pairs);
  const refs = (load, unit) => new Set(load.tokens[unit].filter((t) => t.kind === 'variable').map((t) => t.value));
  const kinship = (oldEntry, newEntry) => {
    const [ka, va] = oldEntry.split(':');
    const [kb, vb] = newEntry.split(':');
    const [ua, ub] = [oldUnit.get(va), newUnit.get(vb)];
    if (ka !== kb || ua === undefined || ub === undefined) return 0;
    const mine = new Set([...refs(before, ua)].filter((v) => v !== va && weak.has(v)).map((v) => weak.get(v)));
    const theirs = refs(after, ub);
    const shared = [...mine].filter((v) => theirs.has(v)).length;
    const told = mine.size ? shared / mine.size : NO_REFS;
    const used = usage.get(va)?.to === vb ? 1 : 0;
    return SHAPE_WEIGHT * likeness(before.shapes[ua], after.shapes[ub]) + REFS_WEIGHT * told + used;
  };
  const [olds, news] = [tableOrder(before), tableOrder(after)];
  const where = new Map(news.map((e, j) => [e, j]));
  const fixed = [];
  olds.forEach((e, i) => {
    const [kind, v] = e.split(':');
    const j = where.get(`${kind}:${known.get(v)}`);
    if (j !== undefined) fixed.push([i, j]);
  });
  const chain = [];
  const tails = [];
  const back = [];
  // Longest run of fixed entries increasing in both tables (patience sorting).
  fixed.forEach(([, j], k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (fixed[tails[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    back[k] = lo ? tails[lo - 1] : -1;
    tails[lo] = k;
  });
  for (let k = tails.at(-1) ?? -1; k >= 0; k = back[k]) chain.unshift(fixed[k]);
  const ends = [[-1, -1], ...chain, [olds.length, news.length]];
  const pairEntry = (i, j) => {
    const [ka, va] = olds[i].split(':');
    const [kb, vb] = news[j].split(':');
    if (ka !== kb || !oldUnit.has(va) || !newUnit.has(vb)) return;
    matches.push([oldUnit.get(va), newUnit.get(vb)]);
    classes.set(va, vb);
  };
  for (let k = 1; k < ends.length; k++) {
    const [i0, j0] = ends[k - 1];
    const [i1, j1] = ends[k];
    if (k < ends.length - 1) pairEntry(i1, j1);
    if (i1 - i0 === j1 - j0) for (let d = 1; d < i1 - i0; d++) pairEntry(i0 + d, j0 + d);
    else {
      const oldGap = olds.slice(i0 + 1, i1);
      const newGap = news.slice(j0 + 1, j1);
      const best = bestInOrder(oldGap.length, newGap.length, (i, j) => kinship(oldGap[i], newGap[j]), LEAST_KINSHIP);
      for (const [i, j] of best) pairEntry(i0 + 1 + i, j0 + 1 + j);
    }
  }
  const declaredNew = new Set(after.bundle.units.flatMap((u) => u.declared));
  const implied = new Map();
  for (const [old, vendor] of classes) {
    const [a, b] = [oldUnit.get(old), newUnit.get(vendor)];
    const own = new Set(before.bundle.units[a].declared);
    const [oldTokens, newTokens] = [before.tokens[a], after.tokens[b]];
    for (const [i, j] of alignTokens(oldTokens, newTokens)) {
      const [from, to] = [oldTokens[i], newTokens[j]];
      if (from.kind !== 'variable' || to.kind !== 'variable' || own.has(from.value)) continue;
      if (!oldUnit.has(from.value) || !declaredNew.has(to.value) || classes.has(from.value) || implied.has(from.value)) continue;
      implied.set(from.value, to.value);
    }
  }
  for (const [old, vendor] of implied) classes.set(old, vendor);
  return { matches, classes };
}

export function step(before, after, names, releaseId, fallback = true) {
  const first = alignUnits(before.shapes, after.shapes);
  const { matches, classes } = anchored(before, after, first);
  const pairs = withAnchors(first, matches);
  const oldMaps = renameMaps(before.source, before.bundle, names);
  const { next, conflicts } = carriedNames(before, after, pairs, oldMaps, names, classes, fallback);
  const taken = takenNames(after.source, after.bundle.ast).members;
  for (const [hash, name] of Object.entries(next.members)) {
    if (!taken.has(name)) continue;
    delete next.members[hash];
    conflicts.push(`member ${name} is a name of the new release itself; ${hash} keeps its hash`);
  }
  const nextNames = { release: releaseId, ...next };
  if (Object.keys(names.ids ?? {}).length) {
    const named = renameMaps(after.source, after.bundle, { ...nextNames, ids: {} }).bindings;
    nextNames.ids = Object.fromEntries(sourceIds(after.bundle, nextNames, named));
  }
  return { pairs, nextNames, conflicts };
}

export function carryNames({ names, oldRelease, via = [], newRelease, releaseId }) {
  let from = load(vendorScript(oldRelease));
  let next = names;
  const releases = [...via, newRelease];
  for (const [k, release] of releases.entries()) {
    const to = load(vendorScript(release));
    const id = k === releases.length - 1 ? releaseId : JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
    next = step(from, to, next, id, k === 0).nextNames;
    from = to;
  }
  return next;
}
