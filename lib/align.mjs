// Lines up two builds of the bundle unit by unit. The vendor renames every variable and re-salts every hashed name
// per build, so units are compared by shape: their tokens with those names left out. Two units of the same shape
// give, token by token, what each old name is called in the new build.
import * as acorn from 'acorn';

const MEMBER = /^_r[0-9a-f]{14}$/;
const ID = /^_i[0-9a-f]{14}$/;
const SHORT = /^[\w$]{1,5}$/;

export function tokenize(text) {
  const tokens = [];
  let previous = '';
  for (const token of acorn.tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module' })) {
    const label = token.type.label;
    let shape = label;
    let kind = null;
    const value = token.value;
    if (label === 'name') {
      if (MEMBER.test(value)) [shape, kind] = ['R', 'member'];
      else if (previous === '.' || previous === '?.') shape = `.${value}`;
      else if (SHORT.test(value)) [shape, kind] = ['V', 'variable'];
      else shape = value;
    } else if (label === 'string') {
      if (MEMBER.test(value)) [shape, kind] = ['"R"', 'member'];
      else if (ID.test(value)) [shape, kind] = ['"I"', 'id'];
      else shape = JSON.stringify(value);
    } else if (label === 'privateId') {
      [shape, kind] = ['P', 'private'];
    } else if (label === 'num' || label === 'regexp' || label === 'template') {
      shape = `${label}:${typeof value === 'object' ? `${value.pattern}/${value.flags}` : String(value)}`;
    } else if (token.type.keyword) shape = token.type.keyword;
    else if (value !== undefined && typeof value === 'string') shape = value;
    tokens.push({ start: token.start, end: token.end, shape, kind, value });
    previous = label;
  }
  return tokens;
}

export const shapeOf = (tokens) => tokens.map((t) => t.shape).join('\u0001');

function longestIncreasing(pairs) {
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
      table[i][j] = a[aFrom + i] === b[bFrom + j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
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

export function likeness(a, b) {
  const count = (shape) => shape.split('\u0001').reduce((map, t) => map.set(t, (map.get(t) ?? 0) + 1), new Map());
  const [x, y] = [count(a), count(b)];
  let both = 0;
  let all = 0;
  for (const [t, n] of x) {
    both += Math.min(n, y.get(t) ?? 0);
    all += Math.max(n, y.get(t) ?? 0);
  }
  for (const [t, n] of y) if (!x.has(t)) all += n;
  return all ? both / all : 0;
}

export function alikeInOrder(a, b, aFrom, aTo, bFrom, bTo, least = 0.5) {
  const n = aTo - aFrom;
  const m = bTo - bFrom;
  if (!n || !m || n * m > 40000) return [];
  const score = Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => likeness(a[aFrom + i], b[bFrom + j])));
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] >= least ? best[i + 1][j + 1] + score[i][j] : 0);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (score[i][j] >= least && best[i][j] === best[i + 1][j + 1] + score[i][j]) out.push([aFrom + i++, bFrom + j++]);
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

export function alignUnits(oldShapes, newShapes) {
  const count = (shapes) => shapes.reduce((map, s) => map.set(s, (map.get(s) ?? 0) + 1), new Map());
  const [oldCount, newCount] = [count(oldShapes), count(newShapes)];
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
    const inner = [[a0, b0], ...commonInOrder(oldShapes, newShapes, a0 + 1, a1, b0 + 1, b1), [a1, b1]];
    for (let q = 1; q < inner.length; q++) {
      const [x0, y0] = inner[q - 1];
      const [x1, y1] = inner[q];
      if (x1 - x0 === y1 - y0) for (let d = 1; d < x1 - x0; d++) pairs.push([x0 + d, y0 + d, false]);
      else for (const [x, y] of alikeInOrder(oldShapes, newShapes, x0 + 1, x1, y0 + 1, y1)) pairs.push([x, y, false]);
      if (q < inner.length - 1) pairs.push([x1, y1, true]);
    }
    if (k < anchors.length - 1) pairs.push([a1, b1, true]);
  }
  return [...pairs, ...moved(oldShapes, newShapes, pairs)].sort((p, q) => p[0] - q[0]);
}

function moved(oldShapes, newShapes, pairs, least = 0.8, fewest = 50) {
  const [usedOld, usedNew] = [new Set(pairs.map((p) => p[0])), new Set(pairs.map((p) => p[1]))];
  const group = (shapes, used) => shapes.reduce((map, s, i) => (used.has(i) || (map.get(s) ?? map.set(s, []).get(s)).push(i), map), new Map());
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
  const scored = a.flatMap((x) => b.map((y) => [x, y, likeness(oldShapes[x], newShapes[y])])).filter((s) => s[2] >= least).sort((p, q) => q[2] - p[2]);
  const [takenOld, takenNew] = [new Set(), new Set()];
  for (const [x, y] of scored) {
    if (takenOld.has(x) || takenNew.has(y)) continue;
    takenOld.add(x);
    takenNew.add(y);
    out.push([x, y, false]);
  }
  return out;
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
  const fallback = { variable: new Map(), member: new Map(), id: new Map() };
  for (const [a, b, same] of pairs) {
    if (same) continue;
    const [x, y] = [oldTokens[a], newTokens[b]];
    for (const [i, j] of alignTokens(x, y)) {
      if (!x[i].kind || x[i].kind === 'private' || x[i].kind !== y[j].kind || votes[x[i].kind].has(x[i].value)) continue;
      const map = fallback[x[i].kind];
      let tally = map.get(x[i].value);
      if (!tally) map.set(x[i].value, (tally = new Map()));
      tally.set(y[j].value, (tally.get(y[j].value) ?? 0) + 1);
    }
  }
  for (const kind of Object.keys(votes)) for (const [name, tally] of fallback[kind]) votes[kind].set(name, tally);
  const settle = (map) => new Map([...map].map(([name, tally]) => {
    const ranked = [...tally].sort((p, q) => q[1] - p[1]);
    const total = ranked.reduce((n, [, c]) => n + c, 0);
    return [name, { to: ranked[0][0], votes: ranked[0][1], total }];
  }));
  return { variable: settle(votes.variable), member: settle(votes.member), id: settle(votes.id) };
}

export function alignTokens(a, b) {
  const ids = new Map();
  const id = (t) => ids.get(t.shape) ?? ids.set(t.shape, ids.size).get(t.shape);
  const [x, y] = [a.map(id), b.map(id)];
  const [n, m] = [x.length, y.length];
  const max = n + m;
  const trace = [];
  let v = new Int32Array(2 * max + 2);
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i++;
        j++;
      }
      v[max + k] = i;
      if (i >= n && j >= m) break outer;
    }
    if (d > 6000) return [];
  }
  const out = [];
  let i = n;
  let j = m;
  for (let d = trace.length - 1; d >= 0 && (i > 0 || j > 0); d--) {
    const row = trace[d];
    const k = i - j;
    const previousK = k === -d || (k !== d && row[max + k - 1] < row[max + k + 1]) ? k + 1 : k - 1;
    const previousI = row[max + previousK];
    const previousJ = previousI - previousK;
    while (i > previousI && j > previousJ) out.push([--i, --j]);
    if (d > 0) {
      i = previousI;
      j = previousJ;
    }
  }
  return out.reverse();
}
