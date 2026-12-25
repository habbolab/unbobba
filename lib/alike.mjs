// Units whose shape occurs more than once. Their shape does not say which is which, so a pair of them has to agree with
// the names that are known for certain; the rest pair by those names and by where they are used, or not at all.
import { ambiguousShapes, counted, nameVotes } from './align.mjs';

const ROUNDS = 4;

// What the units declare whose shape occurs once in both builds.
export const uniquePairs = (before, after, pairs) => {
  const [oldCount, newCount] = [counted(before.shapes), counted(after.shapes)];
  return pairs
    .filter(([a, b, same]) => same && oldCount.get(before.shapes[a]) === 1 && newCount.get(after.shapes[b]) === 1)
    .map(([a, b]) => [before.bundle.units[a].declared, after.bundle.units[b].declared]);
};

const group = (shapes, among, used) => {
  const groups = new Map([...among].map((shape) => [shape, []]));
  shapes.forEach((shape, i) => used.has(i) || groups.get(shape)?.push(i));
  return groups;
};

const flipped = (map) => new Map([...map].map(([from, to]) => [to, from]));

// What is known to be what outside the units themselves: variables by who uses them, or else by the unit that declares
// them when there is only one like it; members when an unchanged unit or a constant's value says so.
function knownNames(before, after, pairs, usage) {
  const variables = new Map([...usage].filter(([, { to }]) => to).map(([name, { to }]) => [name, to]));
  for (const [olds, news] of uniquePairs(before, after, pairs))
    if (olds.length === news.length) olds.forEach((name, i) => variables.has(name) || variables.set(name, news[i]));
  const { member, gone } = nameVotes(pairs, before.tokens, after.tokens);
  const certain = [...member].filter(([, { sure, constant }]) => sure || constant);
  const members = new Map([...[...gone].map((name) => [name, null]), ...certain.map(([name, { to }]) => [name, to])]);
  return {
    variable: { to: variables, from: flipped(variables) },
    member: { to: members, from: flipped(members) },
  };
}

// How many known names two units have in common; below zero when one of them is known to be something else.
function evidence(before, after, a, b, known) {
  const [x, y] = [before.tokens[a], after.tokens[b]];
  const { locals, declared } = before.bundle.units[a];
  const seen = new Set();
  let agree = 0;
  for (let i = 0; i < x.length; i++) {
    const { kind, value } = x[i];
    if (!known[kind] || seen.has(value) || (kind === 'variable' && locals.has(value) && !declared.includes(value)))
      continue;
    seen.add(value);
    const { to, from } = known[kind];
    if (to.has(value) ? to.get(value) !== y[i].value : from.has(y[i].value)) return -1;
    if (to.has(value)) agree++;
  }
  return agree;
}

// The pairs of a group that are each other's best by a clear margin.
function clearPairs(olds, news, score) {
  const table = olds.map((a) => news.map((b) => score(a, b)));
  const isBest = (value, others) => value > 0 && others.filter((other) => other >= value).length === 1;
  return olds.flatMap((a, i) =>
    news
      .filter(
        (_, j) =>
          isBest(table[i][j], table[i]) &&
          isBest(
            table[i][j],
            table.map((row) => row[j]),
          ),
      )
      .map((b) => [a, b, true]),
  );
}

// Gives the pairs, and what stays open as lists of old and new units. `usageOf` gives what the use of each variable in
// the paired units says it is called now.
export function pairAlike(before, after, pairs, usageOf) {
  const scoreBy = (paired, users) => {
    const known = knownNames(before, after, paired, usageOf(users));
    return (a, b) => evidence(before, after, a, b, known);
  };
  const [oldCount, newCount] = [counted(before.shapes), counted(after.shapes)];
  const isRepeated = ([a, b, same]) => same && oldCount.get(before.shapes[a]) + newCount.get(after.shapes[b]) > 2;
  const score = scoreBy(
    pairs.filter((pair) => !isRepeated(pair)),
    pairs,
  );
  const paired = pairs.filter((pair) => !isRepeated(pair) || score(pair[0], pair[1]) >= 0);
  const among = ambiguousShapes(before.shapes, after.shapes);
  const kept = new Set(paired);
  for (const pair of pairs) if (!kept.has(pair)) among.add(before.shapes[pair[0]]);
  const open = () => {
    const olds = group(before.shapes, among, new Set(paired.map(([a]) => a)));
    const news = group(after.shapes, among, new Set(paired.map(([, b]) => b)));
    return [...olds].map(([shape, list]) => [list, news.get(shape)]).filter(([x, y]) => x.length && y.length);
  };
  for (let round = 0; round < ROUNDS && open().length; round++) {
    const alike = scoreBy(paired, paired);
    const fresh = open().flatMap(([olds, news]) => clearPairs(olds, news, alike));
    if (!fresh.length) break;
    paired.push(...fresh);
  }
  return { pairs: paired.sort((p, q) => p[0] - q[0]), open: open() };
}
