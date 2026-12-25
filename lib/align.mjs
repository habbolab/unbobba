// Lines up two builds of the bundle unit by unit. The vendor renames every variable and re-salts every hashed name
// per build, so units are compared by shape: their tokens with those names left out. Two units of the same shape
// give, token by token, what each old name is called in the new build.
import * as acorn from 'acorn';
import { ID_HASH, MEMBER_HASH } from './names.mjs';

const SHORT = /^[\w$]{1,5}$/;
const EMBEDDED = /\bregisterProcessor\(/;

export function tokenize(text) {
  const tokens = [];
  let previous = '';
  for (const token of acorn.tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module' })) {
    const label = token.type.label;
    let shape = label;
    let kind = null;
    const value = token.value;
    if (label === 'template' && EMBEDDED.test(value)) {
      const inner = tokenize(value).map((t) => ({
        ...t,
        start: token.start,
        end: token.end,
        kind: t.kind === 'variable' ? null : t.kind,
      }));
      for (const t of inner) tokens.push(t);
      continue;
    }
    if (label === 'name') {
      if (MEMBER_HASH.test(value)) [shape, kind] = ['R', 'member'];
      else if (previous === '.' || previous === '?.') shape = `.${value}`;
      else if (SHORT.test(value)) [shape, kind] = ['V', 'variable'];
      else shape = value;
    } else if (label === 'string') {
      if (MEMBER_HASH.test(value)) [shape, kind] = ['"R"', 'member'];
      else if (ID_HASH.test(value)) [shape, kind] = ['"I"', 'id'];
      else shape = JSON.stringify(value);
    } else if (label === 'privateId') {
      [shape, kind] = ['P', 'private'];
    } else if (label === 'num' || label === 'regexp' || label === 'template') {
      shape = `${label}:${typeof value === 'object' ? `${value.pattern}/${value.flags}` : String(value)}`;
    } else if (token.type.keyword) shape = token.type.keyword;
    else if (value !== undefined && typeof value === 'string') shape = value;
    const key = tokens.at(-1);
    if (label === ':' && key?.kind === 'variable' && /^[{,]$/.test(tokens.at(-2)?.shape))
      [key.shape, key.kind] = [key.value, null];
    tokens.push({ start: token.start, end: token.end, shape, kind, value });
    previous = label;
  }
  return tokens;
}

export const shapeOf = (tokens) => tokens.map((t) => t.shape).join('\u0001');

export function longestIncreasing(pairs) {
  const tails = [];
  const links = new Array(pairs.length).fill(-1);
  pairs.forEach(([, b], i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < b) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) links[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const out = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = links[i]) out.push(pairs[i]);
  return out.reverse();
}

function commonInOrder(a, b, aFrom, aTo, bFrom, bTo) {
  const n = aTo - aFrom;
  const m = bTo - bFrom;
  if (!n || !m) return [];
  if (n * m > 25e6) return [];
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] =
        a[aFrom + i] === b[bFrom + j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[aFrom + i] === b[bFrom + j]) out.push([aFrom + i++, bFrom + j++]);
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return out;
}

export const counted = (list) => list.reduce((map, t) => map.set(t, (map.get(t) ?? 0) + 1), new Map());
export const likeness = (a, b) => overlap(counted(a.split('\u0001')), counted(b.split('\u0001')));

// How much of two counted lists is the same, from 0 to 1.
function overlap(x, y) {
  let both = 0;
  let all = 0;
  for (const [t, n] of x) {
    both += Math.min(n, y.get(t) ?? 0);
    all += Math.max(n, y.get(t) ?? 0);
  }
  for (const [t, n] of y) if (!x.has(t)) all += n;
  return all ? both / all : 0;
}

const MAX_ALIGN_CELLS = 40000;

// The order-keeping pairing of n old and m new items with the largest total score, counting only pairs that score at
// least `least` (a weighted longest common subsequence). Too large a grid pairs nothing.
export function bestInOrder(n, m, score, least) {
  if (!n || !m || n * m > MAX_ALIGN_CELLS) return [];
  const value = Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => score(i, j)));
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(
        best[i + 1][j],
        best[i][j + 1],
        value[i][j] >= least ? best[i + 1][j + 1] + value[i][j] : 0,
      );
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

function alikeInOrder(a, b, aFrom, aTo, bFrom, bTo, least = 0.5) {
  const score = (i, j) => likeness(a[aFrom + i], b[bFrom + j]);
  return bestInOrder(aTo - aFrom, bTo - bFrom, score, least).map(([i, j]) => [aFrom + i, bFrom + j]);
}

// The shapes both builds have, but not as often: one unit more or less of them moves every other up.
export function ambiguousShapes(oldShapes, newShapes) {
  const [olds, news] = [counted(oldShapes), counted(newShapes)];
  return new Set([...olds].filter(([shape, n]) => news.has(shape) && news.get(shape) !== n).map(([shape]) => shape));
}

// Units with an ambiguous shape are paired only between two neighbours that line up exactly; see alike.mjs for the rest.
export function alignUnits(oldShapes, newShapes) {
  const [oldCount, newCount] = [counted(oldShapes), counted(newShapes)];
  const ambiguous = ambiguousShapes(oldShapes, newShapes);
  const apart = (shapes, side) => shapes.map((s, i) => (ambiguous.has(s) ? `${side} ${i}` : s));
  const [olds, news] = [apart(oldShapes, 'old'), apart(newShapes, 'new')];
  const fits = (x, y) => oldShapes[x] === newShapes[y] || !(ambiguous.has(oldShapes[x]) || ambiguous.has(newShapes[y]));
  const linesUp = (x0, x1, y0, y1) => {
    if (x1 - x0 !== y1 - y0) return false;
    for (let d = 1; d < x1 - x0; d++) if (!fits(x0 + d, y0 + d)) return false;
    return true;
  };
  const where = new Map(newShapes.map((s, i) => [s, i]));
  const unique = [];
  oldShapes.forEach((s, i) => {
    if (oldCount.get(s) === 1 && newCount.get(s) === 1) unique.push([i, where.get(s)]);
  });
  const anchors = [[-1, -1], ...longestIncreasing(unique), [oldShapes.length, newShapes.length]];
  const pairs = [];
  for (let k = 1; k < anchors.length; k++) {
    const [a0, b0] = anchors[k - 1];
    const [a1, b1] = anchors[k];
    const inner = [[a0, b0], ...commonInOrder(olds, news, a0 + 1, a1, b0 + 1, b1), [a1, b1]];
    for (let q = 1; q < inner.length; q++) {
      const [x0, y0] = inner[q - 1];
      const [x1, y1] = inner[q];
      if (linesUp(x0, x1, y0, y1))
        for (let d = 1; d < x1 - x0; d++) pairs.push([x0 + d, y0 + d, ambiguous.has(oldShapes[x0 + d])]);
      else for (const [x, y] of alikeInOrder(olds, news, x0 + 1, x1, y0 + 1, y1)) pairs.push([x, y, false]);
      if (q < inner.length - 1) pairs.push([x1, y1, true]);
    }
    if (k < anchors.length - 1) pairs.push([a1, b1, true]);
  }
  return [...pairs, ...moved(olds, news, pairs)].sort((p, q) => p[0] - q[0]);
}

function moved(oldShapes, newShapes, pairs, least = 0.8, fewest = 50) {
  const [usedOld, usedNew] = [new Set(pairs.map((p) => p[0])), new Set(pairs.map((p) => p[1]))];
  const group = (shapes, used) =>
    shapes.reduce((map, s, i) => (used.has(i) || (map.get(s) ?? map.set(s, []).get(s)).push(i), map), new Map());
  const [olds, news] = [group(oldShapes, usedOld), group(newShapes, usedNew)];
  const out = [];
  for (const [shape, list] of olds) {
    const other = news.get(shape);
    if (other?.length !== list.length) continue;
    list.forEach((a, k) => out.push([a, other[k], true]));
    olds.delete(shape);
    news.delete(shape);
  }
  const big = (shapes) => (i) => shapes[i].split('\u0001').length >= fewest;
  const [a, b] = [[...olds.values()].flat().filter(big(oldShapes)), [...news.values()].flat().filter(big(newShapes))];
  if (!a.length || !b.length || a.length * b.length > 40000) return out;
  const scored = a
    .flatMap((x) => b.map((y) => [x, y, likeness(oldShapes[x], newShapes[y])]))
    .filter((s) => s[2] >= least)
    .sort((p, q) => q[2] - p[2]);
  const [takenOld, takenNew] = [new Set(), new Set()];
  for (const [x, y] of scored) {
    if (takenOld.has(x) || takenNew.has(y)) continue;
    takenOld.add(x);
    takenNew.add(y);
    out.push([x, y, false]);
  }
  return out;
}

const WINDOWS = [
  [3, 4],
  [1, 2],
];
const LEAST_ALIKE = 0.5;
const ROUNDS = 4;
const MOST_ALIKE = 40;
const isWide = (place) => place.split(' ').length > WINDOWS[1][0] + WINDOWS[1][1] + 1;
const LEAST_ALIKE_IN_PLACE = 0.2;
const MOSTLY = 0.5;
const ORDER_WEIGHT = 0.5;
const TOP_LEVEL = /^[\w$]{3,}$/;

// The places each member is used in, as the code around it. Names both builds are known to share stand as they are.
function placesOf(units, known, wanted, kind = 'member') {
  const places = new Map();
  for (const tokens of units) {
    const around = tokens.map((t) => {
      if (t.kind === 'member') return known.member(t.value) ?? 'R';
      return (t.kind === 'variable' && TOP_LEVEL.test(t.value) && known.variable(t.value)) || t.shape;
    });
    tokens.forEach((t, i) => {
      if (t.kind !== kind || !wanted(t.value)) return;
      const list = places.get(t.value) ?? places.set(t.value, []).get(t.value);
      for (const [before, after] of WINDOWS)
        list.push([...around.slice(Math.max(0, i - before), i), '*', ...around.slice(i + 1, i + 1 + after)].join(' '));
    });
  }
  return new Map([...places].map(([name, list]) => [name, counted(list)]));
}

const NOTHING_KNOWN = { member: () => null, variable: () => null };

// The private fields of two versions of a class, paired by how they are used, the most alike first.
export function alikePrivates(oldTokens, newTokens) {
  const [olds, news] = [oldTokens, newTokens].map((tokens) => placesOf([tokens], NOTHING_KNOWN, () => true, 'private'));
  const scored = [...olds].flatMap(([from, places]) =>
    [...news].map(([to, others]) => [from, to, overlap(places, others)]),
  );
  const pairs = new Map();
  const taken = new Set();
  for (const [from, to, score] of scored.sort((p, q) => q[2] - p[2])) {
    if (score < LEAST_ALIKE_IN_PLACE || pairs.has(from) || taken.has(to)) continue;
    pairs.set(from, to);
    taken.add(to);
  }
  return pairs;
}

// Members that only occur in units that changed go to the new member that is used most alike, the order in the code
// deciding between equals. One that nothing new is used like is gone.
function membersByUse(pairs, lined, oldTokens, newTokens, settled) {
  const units = pairs.map(([a, b]) => [oldTokens[a], newTokens[b]]);
  const inOrder = new Map();
  const near = new Map();
  units.forEach(([x, y], n) =>
    lined[n].forEach(([i, j]) => {
      if (x[i].kind !== 'member' || y[j].kind !== 'member') return;
      const key = `${x[i].value} ${y[j].value}`;
      inOrder.set(key, (inOrder.get(key) ?? 0) + 1);
      (near.get(x[i].value) ?? near.set(x[i].value, new Set()).get(x[i].value)).add(y[j].value);
    }),
  );
  const uses = new Map();
  for (const [x] of units) for (const t of x) if (t.kind === 'member') uses.set(t.value, (uses.get(t.value) ?? 0) + 1);
  const found = new Map();
  for (let round = 0, before = -1; round < ROUNDS && before < found.size; round++) {
    before = found.size;
    const known = new Map([...settled.member, ...found]);
    const [taken, variables] = [new Set(known.values()), new Set(settled.variable.values())];
    const olds = placesOf(
      units.map(([x]) => x),
      { member: (name) => known.get(name), variable: (name) => settled.variable.get(name) },
      (name) => !known.has(name),
    );
    const news = placesOf(
      units.map(([, y]) => y),
      { member: (name) => (taken.has(name) ? name : null), variable: (name) => (variables.has(name) ? name : null) },
      (name) => !taken.has(name),
    );
    const at = new Map();
    for (const [name, places] of news)
      for (const place of places.keys()) if (isWide(place)) (at.get(place) ?? at.set(place, []).get(place)).push(name);
    const candidates = new Map([...olds.keys()].map((name) => [name, new Set(near.get(name))]));
    for (const [name, places] of olds) {
      for (const place of places.keys())
        if (at.get(place)?.length <= MOST_ALIKE) for (const other of at.get(place)) candidates.get(name).add(other);
    }
    const scored = [];
    for (const [from, tos] of candidates)
      for (const to of tos) {
        if (!news.has(to)) continue;
        const alike = overlap(olds.get(from), news.get(to));
        const placed = (inOrder.get(`${from} ${to}`) ?? 0) / uses.get(from);
        if (alike >= (placed >= MOSTLY ? LEAST_ALIKE_IN_PLACE : LEAST_ALIKE))
          scored.push([from, to, alike + ORDER_WEIGHT * placed]);
      }
    const gone = new Set();
    const isOpen = ([from, to]) => !found.has(from) && !gone.has(to);
    const byScore = Map.groupBy(scored, ([, , score]) => score);
    for (const [, equals] of [...byScore].sort(([p], [q]) => q - p)) {
      const open = equals.filter(isOpen);
      const [froms, tos] = [counted(open.map(([from]) => from)), counted(open.map(([, to]) => to))];
      for (const [from, to] of open) {
        if (froms.get(from) > 1 || tos.get(to) > 1) continue;
        gone.add(to);
        found.set(from, to);
      }
    }
  }
  return found;
}

const VALUE = /^(num:|")/;

// The static members a unit sets to a value nothing else in it is set to, by that value.
function constantsOf(tokens) {
  const all = tokens.flatMap((t, i) => {
    const value = tokens[i + 2]?.shape;
    const isConstant = t.kind === 'member' && tokens[i - 1]?.shape === 'static' && tokens[i + 1]?.shape === '=';
    return isConstant && VALUE.test(value) ? [[value, t.value]] : [];
  });
  const count = counted(all.map(([value]) => value));
  return new Map(all.filter(([value]) => count.get(value) === 1));
}

function constantPairs(pairs, oldTokens, newTokens) {
  const constants = new Map();
  const gone = new Set();
  for (const [a, b] of pairs) {
    const news = constantsOf(newTokens[b]);
    for (const [value, name] of news.size ? constantsOf(oldTokens[a]) : []) {
      if (news.has(value)) constants.set(name, news.get(value));
      else gone.add(name);
    }
  }
  return { constants, gone };
}

export function nameVotes(pairs, oldTokens, newTokens) {
  const votes = { variable: new Map(), member: new Map(), id: new Map() };
  for (const [a, b, same] of pairs) {
    if (!same) continue;
    const [x, y] = [oldTokens[a], newTokens[b]];
    for (let i = 0; i < x.length; i++) {
      if (!x[i].kind || x[i].kind === 'private') continue;
      const map = votes[x[i].kind];
      let tally = map.get(x[i].value);
      if (!tally) map.set(x[i].value, (tally = new Map()));
      tally.set(y[i].value, (tally.get(y[i].value) ?? 0) + 1);
    }
  }
  const fallback = { variable: new Map(), id: new Map() };
  const changed = pairs.filter(([, , same]) => !same);
  const lined = changed.map(([a, b]) => alignTokens(oldTokens[a], newTokens[b]));
  for (const [n, [a, b]] of changed.entries()) {
    const [x, y] = [oldTokens[a], newTokens[b]];
    for (const [i, j] of lined[n]) {
      if (!fallback[x[i].kind] || x[i].kind !== y[j].kind || votes[x[i].kind].has(x[i].value)) continue;
      const map = fallback[x[i].kind];
      let tally = map.get(x[i].value);
      if (!tally) map.set(x[i].value, (tally = new Map()));
      tally.set(y[j].value, (tally.get(y[j].value) ?? 0) + 1);
    }
  }
  const weak = new Set(Object.values(fallback).flatMap((map) => [...map.keys()]));
  for (const kind of Object.keys(fallback)) for (const [name, tally] of fallback[kind]) votes[kind].set(name, tally);
  const settle = (map) =>
    new Map(
      [...map].map(([name, tally]) => {
        const ranked = [...tally].sort((p, q) => q[1] - p[1]);
        const total = ranked.reduce((n, [, c]) => n + c, 0);
        return [name, { to: ranked[0][0], votes: ranked[0][1], total, sure: !weak.has(name) }];
      }),
    );
  const member = settle(votes.member);
  const sure = (map) => new Map([...map].filter(([, vote]) => vote.sure).map(([name, { to }]) => [name, to]));
  const variable = settle(votes.variable);
  const { constants, gone } = constantPairs(changed, oldTokens, newTokens);
  const settled = { member: new Map([...constants, ...sure(member)]), variable: sure(variable) };
  for (const [name, to] of constants)
    if (!member.has(name)) member.set(name, { to, votes: 1, total: 1, sure: false, constant: true });
  for (const [name, to] of membersByUse(changed, lined, oldTokens, newTokens, settled))
    member.set(name, { to, votes: 1, total: 1, sure: false });
  return { variable, member, id: settle(votes.id), gone };
}

const MOST_EDITS = 6000;

// The tokens two texts have in common, in order (Myers' shortest edit script), as pairs of positions.
export function alignTokens(a, b) {
  const ids = new Map();
  const id = (t) => ids.get(t.shape) ?? ids.set(t.shape, ids.size).get(t.shape);
  const [x, y] = [a.map(id), b.map(id)];
  const [n, m] = [x.length, y.length];
  const center = n + m + 1;
  const v = new Int32Array(2 * center + 1);
  const trace = [];
  const down = (row, at, d, k) => k === -d || (k !== d && row[at + k - 1] < row[at + k + 1]);
  outer: for (let d = 0; d <= n + m; d++) {
    if (d > MOST_EDITS) return [];
    trace.push(v.slice(center - d - 1, center + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let i = down(v, center, d, k) ? v[center + k + 1] : v[center + k - 1] + 1;
      while (i < n && i - k < m && x[i] === y[i - k]) i++;
      v[center + k] = i;
      if (i >= n && i - k >= m) break outer;
    }
  }
  const out = [];
  let [i, j] = [n, m];
  for (let d = trace.length - 1; d >= 0 && (i > 0 || j > 0); d--) {
    const [row, at] = [trace[d], d + 1];
    const k = i - j;
    const from = down(row, at, d, k) ? k + 1 : k - 1;
    const [previousI, previousJ] = [row[at + from], row[at + from] - from];
    while (i > previousI && j > previousJ) out.push([--i, --j]);
    if (d > 0) [i, j] = [previousI, previousJ];
  }
  return out.reverse();
}
