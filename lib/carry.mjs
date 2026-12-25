// Carries the names of one build of the bundle to the next. The builds are lined up unit by unit, and every name goes
// to what the new build calls the same thing.
import {
  alikePrivates,
  alignTokens,
  alignUnits,
  bestInOrder,
  likeness,
  longestIncreasing,
  nameVotes,
  shapeOf,
  tokenize,
} from './align.mjs';
import { pairAlike, uniquePairs } from './alike.mjs';
import { readBundle, renameMaps, sourceIds } from './import.mjs';
import { takenNames } from './names.mjs';
import { vendorScript } from './release.mjs';
import { releaseIdOf } from './releases.mjs';

const TABLE_MIN_ENTRIES = 50;
const SHAPE_WEIGHT = 0.4;
const REFS_WEIGHT = 0.6;
const NO_REFS = 0.5;
const LEAST_KINSHIP = 0.4;

const partShapes = ({ bundle, tokens }, index) => {
  const { start, parts } = bundle.units[index];
  return parts.map((part) => [
    part.name,
    shapeOf(tokens[index].filter((t) => t.start >= part.start - start && t.end <= part.end - start)),
  ]);
};

// What two versions of a unit declare, paired by what it looks like, the most alike first; what is left over in units
// of the same size pairs in order.
function alikeParts(olds, news) {
  const scored = olds.flatMap(([name, shape], i) =>
    news.map(([to, other], j) => ({ name, to, score: likeness(shape, other), apart: Math.abs(i - j) })),
  );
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

function carriedPrivates(before, after, pairs, privates = {}) {
  const next = {};
  for (const [a, b] of pairs) {
    const known = privates[before.bundle.units[a].binding];
    if (!known) continue;
    const named = [...alikePrivates(before.tokens[a], after.tokens[b])].filter(([from]) => known[from]);
    if (named.length)
      next[after.bundle.units[b].binding] = Object.fromEntries(named.map(([from, to]) => [to, known[from]]));
  }
  return Object.keys(next).length ? next : null;
}

// The names of the old build mapped onto the new one, strongest evidence first: units whose shape occurs once in
// both builds, the classes the message table anchors, how a name is used inside units that did not change, then
// the declarations of every paired unit in order. A new variable takes the first name offered to it.
function carriedNames(before, after, pairs, oldMaps, names, classes = new Map(), fallback = true) {
  const source = (name) =>
    fallback ? oldMaps.bindings.get(name) : (names.classes?.[name]?.name ?? names.bindings?.[name]);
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
    const strongestFirst = [...map].sort(
      ([a, x], [b, y]) => y.sure - x.sure || Boolean(known?.[b]) - Boolean(known?.[a]) || y.votes - x.votes,
    );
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
  const privates = carriedPrivates(before, after, pairs, names.privates);
  if (privates) next.privates = privates;
  carry(votes.member, next.members, names.members);
  carry(votes.id, next.ids, names.ids);
  return { next, conflicts };
}

const load = (source) => {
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
  return new Map(
    [...tally].map(([v, votes]) => {
      const ranked = [...votes].sort((first, second) => second[1] - first[1]);
      return [
        v,
        { to: ranked.length === 1 || ranked[0][1] > 2 * ranked[1][1] ? ranked[0][0] : null, votes: ranked[0][1] },
      ];
    }),
  );
}

// The unit pairs with the anchored matches put in, replacing any pair that used one of their units.
function withAnchors(pairs, matches) {
  const known = new Set(pairs.filter(([x, y]) => matches.some(([a, b]) => a === x && b === y)).map(([x]) => x));
  const fresh = matches.filter(([a]) => !known.has(a));
  if (!fresh.length) return pairs;
  const [olds, news] = [new Set(fresh.map(([a]) => a)), new Set(fresh.map(([, b]) => b))];
  return [...pairs.filter(([x, y]) => !olds.has(x) && !news.has(y)), ...fresh.map(([a, b]) => [a, b, false])].sort(
    (p, q) => p[0] - q[0],
  );
}

const ENTRY = /this\.(events|composers)\[[^\]]+\]\s*=\s*([\w$]+)/g;

// The entries of the message table in order, each with the unit that declares its class.
function messageTable(build) {
  const at = build.tokens.findIndex(TABLE);
  if (at < 0) return null;
  const unitOf = new Map(build.bundle.units.flatMap((unit, i) => unit.declared.map((variable) => [variable, i])));
  const { start, end } = build.bundle.units[at];
  const entries = [...build.source.slice(start, end).matchAll(ENTRY)].map(([, kind, variable]) => ({
    kind,
    variable,
    unit: unitOf.get(variable),
  }));
  return { at, unitOf, entries };
}

// What the variables of units that pair one to one are called in the new build; the first pair that says so counts.
function declaredPairs(declaredLists) {
  const known = new Map();
  for (const [olds, news] of declaredLists) {
    if (olds.length === news.length) olds.forEach((variable, i) => known.has(variable) || known.set(variable, news[i]));
  }
  return known;
}

// How much two entries of the message table are the same class: by shape, by the known classes both use, and by
// where they are used.
function kinshipOf(before, after, pairs, certain) {
  const known = declaredPairs([
    ...certain,
    ...pairs.map(([a, b]) => [before.bundle.units[a].declared, after.bundle.units[b].declared]),
  ]);
  const usage = usageVotes(before, after, pairs);
  const uses = (build, unit) => new Set(build.tokens[unit].filter((t) => t.kind === 'variable').map((t) => t.value));
  return (a, b) => {
    if (a.kind !== b.kind || a.unit === undefined || b.unit === undefined) return 0;
    const mine = [...uses(before, a.unit)].filter((variable) => variable !== a.variable && known.has(variable));
    const theirs = uses(after, b.unit);
    const shared = mine.length
      ? mine.filter((variable) => theirs.has(known.get(variable))).length / mine.length
      : NO_REFS;
    const used = usage.get(a.variable)?.to === b.variable ? 1 : 0;
    return SHAPE_WEIGHT * likeness(before.shapes[a.unit], after.shapes[b.unit]) + REFS_WEIGHT * shared + used;
  };
}

// Pairs the entries of two message tables. Both builds register the classes in the same order, so entries known to
// be the same anchor the tables; those between two anchors pair in order, or by kinship when the gaps differ in length.
function pairEntries(olds, news, certain, kinship) {
  const at = new Map(news.map(({ kind, variable }, j) => [`${kind}:${variable}`, j]));
  const known = declaredPairs(certain);
  const fixed = olds.flatMap(({ kind, variable }, i) => {
    const j = at.get(`${kind}:${known.get(variable)}`);
    return j === undefined ? [] : [[i, j]];
  });
  const anchors = [[-1, -1], ...longestIncreasing(fixed), [olds.length, news.length]];
  const found = [];
  for (let k = 1; k < anchors.length; k++) {
    const [[i0, j0], [i1, j1]] = [anchors[k - 1], anchors[k]];
    if (k < anchors.length - 1) found.push([i1, j1]);
    if (i1 - i0 === j1 - j0) for (let d = 1; d < i1 - i0; d++) found.push([i0 + d, j0 + d]);
    else {
      const score = (i, j) => kinship(olds[i0 + 1 + i], news[j0 + 1 + j]);
      for (const [i, j] of bestInOrder(i1 - i0 - 1, j1 - j0 - 1, score, LEAST_KINSHIP))
        found.push([i0 + 1 + i, j0 + 1 + j]);
    }
  }
  return found
    .map(([i, j]) => [olds[i], news[j]])
    .filter(([a, b]) => a.kind === b.kind && a.unit !== undefined && b.unit !== undefined);
}

// The variables a class of the message table uses (its parser, above all) go with it.
function impliedBy(before, after, classes, oldTable, newTable) {
  const implied = new Map();
  for (const [old, vendor] of classes) {
    const [a, b] = [oldTable.unitOf.get(old), newTable.unitOf.get(vendor)];
    const own = new Set(before.bundle.units[a].declared);
    for (const [i, j] of alignTokens(before.tokens[a], after.tokens[b])) {
      const [from, to] = [before.tokens[a][i], after.tokens[b][j]];
      if (from.kind !== 'variable' || to.kind !== 'variable' || own.has(from.value)) continue;
      if (
        !oldTable.unitOf.has(from.value) ||
        !newTable.unitOf.has(to.value) ||
        classes.has(from.value) ||
        implied.has(from.value)
      )
        continue;
      implied.set(from.value, to.value);
    }
  }
  return implied;
}

// The units and classes the message table pairs.
function anchored(before, after, pairs) {
  const [oldTable, newTable] = [messageTable(before), messageTable(after)];
  if (!oldTable || !newTable) return { matches: [], classes: new Map() };
  const certain = uniquePairs(before, after, pairs);
  const entries = pairEntries(oldTable.entries, newTable.entries, certain, kinshipOf(before, after, pairs, certain));
  const classes = new Map(entries.map(([a, b]) => [a.variable, b.variable]));
  const matches = [[oldTable.at, newTable.at], ...entries.map(([a, b]) => [a.unit, b.unit])];
  return { matches, classes: new Map([...classes, ...impliedBy(before, after, classes, oldTable, newTable)]) };
}

export function step(before, after, names, releaseId, fallback = true) {
  const first = alignUnits(before.shapes, after.shapes);
  const { matches, classes } = anchored(before, after, first);
  const { pairs, open } = pairAlike(before, after, withAnchors(first, matches), (known) =>
    usageVotes(before, after, known),
  );
  const oldMaps = renameMaps(before.source, before.bundle, names);
  const { next, conflicts } = carriedNames(before, after, pairs, oldMaps, names, classes, fallback);
  const taken = takenNames(after.source, after.bundle.ast);
  for (const [variable, name] of [...Object.entries(next.bindings), ...Object.entries(next.classes)]) {
    const old = name.name ?? name;
    if (old === variable || !taken.variables.has(old)) continue;
    if (next.classes[variable]) delete next.classes[variable];
    else delete next.bindings[variable];
    conflicts.push(`${old} is a name of the new release itself; its ${variable} has no name now`);
  }
  for (const [hash, name] of Object.entries(next.members)) {
    if (!taken.members.has(name)) continue;
    delete next.members[hash];
    conflicts.push(`member ${name} is a name of the new release itself; ${hash} keeps its hash`);
  }
  const carried = new Set([...Object.values(next.classes).map(({ name }) => name), ...Object.values(next.bindings)]);
  for (const [olds, news] of open) {
    const lost = olds
      .flatMap((i) => before.bundle.units[i].declared.map((variable) => names.classes?.[variable]?.name))
      .filter((name) => name && !carried.has(name));
    if (lost.length) conflicts.push(`${lost.join(', ')}: gone, or among ${news.length} new that look the same`);
  }
  const nextNames = { release: releaseId, ...next };
  if (Object.keys(names.ids ?? {}).length) {
    const named = renameMaps(after.source, after.bundle, { ...nextNames, ids: {} }).bindings;
    nextNames.ids = Object.fromEntries(sourceIds(after.bundle, nextNames, named));
  }
  return { pairs, nextNames, conflicts };
}

// Carries names through each release of `via` in turn. `steps` gives what every step found.
export function carryThrough({ names, oldRelease, releases }) {
  let from = load(vendorScript(oldRelease));
  const steps = [{ build: from, names }];
  for (const [k, release] of releases.entries()) {
    const to = load(vendorScript(release));
    const id = releaseIdOf(release);
    const { pairs, nextNames, conflicts } = step(from, to, steps.at(-1).names, id, k === 0);
    steps.push({ id, build: to, names: nextNames, pairs, conflicts });
    from = to;
  }
  return steps;
}

export const carryNames = (options) => carryThrough(options).at(-1).names;
