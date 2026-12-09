// Moves the source tree to a new vendor release. The old and the new bundle are lined up unit by unit, every name
// the tree uses is carried to what the new build calls it, and each file is merged three ways: the old release as
// imported (base), the tree (ours), the new release as imported with the carried names (theirs).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { alignTokens, alignUnits, likeness, nameVotes, shapeOf, tokenize } from './align.mjs';
import { ORDER, readBundle, renameMaps, sourceIds, unitPaths } from './import.mjs';
import { importRelease, vendorScript } from './release.mjs';
import { takenNames } from './names.mjs';
import { alignLocals } from './locals.mjs';

const TEXT = /\.(js|txt|xml|json|html|webmanifest|css|md)$/;

function carried(before, after, pairs, oldMaps, names, classes = new Map()) {
  const votes = nameVotes(pairs, before.tokens, after.tokens);
  const next = { classes: {}, bindings: {}, members: {}, ids: {} };
  const taken = new Set();
  const given = new Set();
  const give = (vendor, source, entry) => {
    if (!vendor || taken.has(vendor) || (source && given.has(source))) return;
    taken.add(vendor);
    given.add(source);
    if (entry) next.classes[vendor] = { ...entry, name: source };
    else next.bindings[vendor] = source;
  };
  const count = (shapes) => shapes.reduce((map, shape) => map.set(shape, (map.get(shape) ?? 0) + 1), new Map());
  const [oldCount, newCount] = [count(before.shapes), count(after.shapes)];
  for (const [a, b, same] of pairs) {
    if (!same || oldCount.get(before.shapes[a]) !== 1 || newCount.get(after.shapes[b]) !== 1) continue;
    const [x, y] = [before.bundle.units[a].declared, after.bundle.units[b].declared];
    if (x.length === y.length) x.forEach((name, i) => give(y[i], oldMaps.bindings.get(name), names.classes?.[name]));
  }
  for (const [old, vendor] of classes) give(vendor, oldMaps.bindings.get(old), names.classes?.[old]);
  const declaredBefore = new Set(before.bundle.units.flatMap((u) => u.declared));
  const declaredAfter = new Set(after.bundle.units.flatMap((u) => u.declared));
  for (const [old, vote] of usageVotes(before, after, pairs)) {
    if (vote.to && declaredBefore.has(old) && declaredAfter.has(vote.to)) give(vote.to, oldMaps.bindings.get(old), names.classes?.[old]);
  }
  const declaredNew = new Set(after.bundle.units.flatMap((u) => u.declared));
  for (const [a, b, same] of pairs) {
    const [x, y] = [before.bundle.units[a], after.bundle.units[b]];
    if (same || x.declared.length === y.declared.length) {
      x.declared.forEach((name, i) => give(y.declared[i], oldMaps.bindings.get(name), names.classes?.[name]));
      continue;
    }
    const tokens = new Map(alignTokens(before.tokens[a], after.tokens[b]).map(([i, j]) => [before.tokens[a][i].value, after.tokens[b][j].value]));
    for (const name of x.declared) if (declaredNew.has(tokens.get(name))) give(tokens.get(name), oldMaps.bindings.get(name), names.classes?.[name]);
  }
  const conflicts = [];
  const carry = (map, target, known) => {
    const used = new Set();
    for (const [old, vote] of map) {
      if (used.has(vote.to)) {
        conflicts.push(`${old} and another name both became ${vote.to}`);
        continue;
      }
      used.add(vote.to);
      target[vote.to] = known?.[old] ?? old;
    }
  };
  for (const [a, b, same] of pairs) {
    const [x, y] = [before.bundle.units[a], after.bundle.units[b]];
    const known = names.privates?.[x.declared[0]];
    if (!known || !y.declared[0]) continue;
    const [p, q] = [before.tokens[a], after.tokens[b]];
    const lined = same ? p.map((_, i) => [i, i]) : alignTokens(p, q);
    const map = {};
    for (const [i, j] of lined) if (p[i].kind === 'private' && q[j]?.kind === 'private' && known[p[i].value]) map[q[j].value] = known[p[i].value];
    if (Object.keys(map).length) (next.privates ??= {})[y.declared[0]] = map;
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

function merge(ours, base, theirs) {
  const result = spawnSync('git', ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'old release', '-L', 'new release', ours, base, theirs], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.status < 0 || result.status > 127 || result.error) throw new Error(`git merge-file failed on ${ours}: ${result.stderr}`);
  return { text: result.stdout, conflicts: result.status };
}

const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => join(f, x)) : [f])) : []);
const same = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));

function mergeFile(ours, base, theirs, report, label) {
  const [o, b, t] = [existsSync(ours), existsSync(base), existsSync(theirs)];
  if (!t) {
    if (!o) return;
    if (!b) return;
    if (same(ours, base)) rmSync(ours);
    else report.conflicts.push(`${label}: removed by the new release, changed here (left in place)`);
    return;
  }
  if (!o) {
    if (b) return void report.notes.push(`${label}: removed here, still in the new release (left out)`);
    mkdirSync(dirname(ours), { recursive: true });
    cpSync(theirs, ours);
    report.added++;
    return;
  }
  if (same(theirs, ours) || (b && same(theirs, base))) return;
  if (b && same(ours, base)) {
    cpSync(theirs, ours);
    report.taken++;
    return;
  }
  if (!b || !TEXT.test(ours)) return void report.conflicts.push(`${label}: changed here and by the new release (left as it is here)`);
  const merged = merge(ours, base, theirs);
  writeFileSync(ours, merged.text);
  if (merged.conflicts) report.conflicts.push(`${label}: ${merged.conflicts} conflict(s) marked in the file`);
  else report.merged++;
}

const TABLE = (tokens) => tokens.filter((t) => t.shape === '.composers').length > 50;

function usageVotes(before, after, pairs) {
  const tally = new Map();
  for (const [a, b, same] of pairs) {
    if (!same) continue;
    const own = new Set(before.bundle.units[a].declared);
    const [x, y] = [before.tokens[a], after.tokens[b]];
    for (let i = 0; i < x.length; i++) {
      if (x[i].kind !== 'variable' || own.has(x[i].value)) continue;
      const votes = tally.get(x[i].value) ?? tally.set(x[i].value, new Map()).get(x[i].value);
      votes.set(y[i].value, (votes.get(y[i].value) ?? 0) + 1);
    }
  }
  return new Map([...tally].map(([v, votes]) => {
    const ranked = [...votes].sort((p, q) => q[1] - p[1]);
    return [v, { to: ranked.length === 1 || ranked[0][1] > 2 * ranked[1][1] ? ranked[0][0] : null, votes: ranked[0][1] }];
  }));
}

function bestInOrder(n, m, score, least) {
  if (!n || !m || n * m > 40000) return [];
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

function force(pairs, matches) {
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

export function anchored(before, after, pairs) {
  const unitOf = (load) => new Map(load.bundle.units.flatMap((u, i) => u.declared.map((v) => [v, i])));
  const [oldUnit, newUnit] = [unitOf(before), unitOf(after)];
  const matches = [];
  const classes = new Map();
  const table = [before.tokens.findIndex(TABLE), after.tokens.findIndex(TABLE)];
  if (table[0] < 0 || table[1] < 0) return { matches, classes };
  matches.push(table);
  const known = new Map();
  const count = (shapes) => shapes.reduce((map, shape) => map.set(shape, (map.get(shape) ?? 0) + 1), new Map());
  const [oldCount, newCount] = [count(before.shapes), count(after.shapes)];
  for (const [a, b, same] of pairs) {
    if (!same || oldCount.get(before.shapes[a]) !== 1 || newCount.get(after.shapes[b]) !== 1) continue;
    const [x, y] = [before.bundle.units[a].declared, after.bundle.units[b].declared];
    if (x.length === y.length) x.forEach((v, i) => known.set(v, y[i]));
  }
  const weak = new Map(known);
  for (const [a, b] of pairs) {
    const [x, y] = [before.bundle.units[a].declared, after.bundle.units[b].declared];
    if (x.length === y.length) x.forEach((v, i) => weak.has(v) || weak.set(v, y[i]));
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
    const told = mine.size ? shared / mine.size : 0.5;
    const used = usage.get(va)?.to === vb ? 1 : 0;
    return 0.4 * likeness(before.shapes[ua], after.shapes[ub]) + 0.6 * told + used;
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
  const take = (i, j) => {
    const [ka, va] = olds[i].split(':');
    const [kb, vb] = news[j].split(':');
    if (ka !== kb || !oldUnit.has(va) || !newUnit.has(vb)) return;
    matches.push([oldUnit.get(va), newUnit.get(vb)]);
    classes.set(va, vb);
  };
  for (let k = 1; k < ends.length; k++) {
    const [i0, j0] = ends[k - 1];
    const [i1, j1] = ends[k];
    if (k < ends.length - 1) take(i1, j1);
    if (i1 - i0 === j1 - j0) for (let d = 1; d < i1 - i0; d++) take(i0 + d, j0 + d);
    else {
      const a = olds.slice(i0 + 1, i1);
      const b = news.slice(j0 + 1, j1);
      for (const [x, y] of bestInOrder(a.length, b.length, (x, y) => kinship(a[x], b[y]), 0.4)) take(i0 + 1 + x, j0 + 1 + y);
    }
  }
  const declaredNew = new Set(after.bundle.units.flatMap((u) => u.declared));
  const implied = new Map();
  for (const [old, vendor] of classes) {
    const [a, b] = [oldUnit.get(old), newUnit.get(vendor)];
    const own = new Set(before.bundle.units[a].declared);
    const [x, y] = [before.tokens[a], after.tokens[b]];
    for (const [i, j] of alignTokens(x, y)) {
      if (x[i].kind !== 'variable' || y[j].kind !== 'variable' || own.has(x[i].value) || !oldUnit.has(x[i].value) || !declaredNew.has(y[j].value)) continue;
      if (classes.has(x[i].value) || implied.has(x[i].value)) continue;
      implied.set(x[i].value, y[j].value);
    }
  }
  for (const [old, vendor] of implied) classes.set(old, vendor);
  return { matches, classes };
}

export function step(before, after, names, releaseId) {
  const first = alignUnits(before.shapes, after.shapes);
  const { matches, classes } = anchored(before, after, first);
  const pairs = force(first, matches);
  const oldMaps = renameMaps(before.source, before.bundle, names);
  const { next, conflicts } = carried(before, after, pairs, oldMaps, names, classes);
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

export async function update({ tree, names, oldRelease, newRelease, work, releaseId, take = new Set(), via = [] }) {
  const before = load(vendorScript(oldRelease));
  let after = before;
  let nextNames = names;
  let pairs = before.bundle.units.map((_, i) => [i, i, true]);
  const conflicts = [];
  const releases = [...via, newRelease];
  for (const [k, release] of releases.entries()) {
    const from = after;
    after = load(vendorScript(release));
    const id = k === releases.length - 1 ? releaseId : JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
    const result = step(from, after, nextNames, id);
    nextNames = result.nextNames;
    conflicts.push(...result.conflicts.map((c) => (releases.length > 1 ? `${id}: ${c}` : c)));
    const forward = new Map(result.pairs.map(([x, y, same]) => [x, [y, same]]));
    pairs = pairs.filter(([, y]) => forward.has(y)).map(([x, y, same]) => [x, forward.get(y)[0], same && forward.get(y)[1]]);
  }

  const [base, theirs] = [join(work, 'base'), join(work, 'theirs')];
  rmSync(work, { recursive: true, force: true });
  await importRelease({ release: oldRelease, names, out: base });
  const oldPaths = readFileSync(join(base, 'code', ORDER), 'utf8').trim().split('\n');
  const newMaps = renameMaps(after.source, after.bundle, nextNames);
  const partner = new Map(pairs.map(([a, b]) => [b, a]));
  const usedPaths = new Set(pairs.map(([a]) => oldPaths[a].toLowerCase()));
  const paths = unitPaths(after.bundle, nextNames, newMaps.bindings).map((path, index) => {
    if (partner.has(index)) return oldPaths[partner.get(index)];
    let free = path;
    for (let n = 2; usedPaths.has(free.toLowerCase()); n++) free = path.replace(/(-\d+)?\.js$/, `-${n}.js`);
    usedPaths.add(free.toLowerCase());
    return free;
  });
  await importRelease({ release: newRelease, names: nextNames, out: theirs, paths });
  const [oldId, newId] = [`"${names.release}"`, `"${releaseId}"`];
  const swap = (dir, from, to) => {
    for (const file of walk(join(dir, 'code')).filter((f) => f.endsWith('.js'))) {
      const text = readFileSync(join(dir, 'code', file), 'utf8');
      if (text.includes(from)) writeFileSync(join(dir, 'code', file), text.replaceAll(from, to));
    }
  };
  if (names.release && names.release !== releaseId) swap(theirs, newId, oldId);
  for (const file of walk(join(theirs, 'code')).filter((f) => f.endsWith('.js'))) {
    const [b, t, o] = [join(base, 'code', file), join(theirs, 'code', file), join(tree, 'code', file)];
    if (!existsSync(b) || !existsSync(o) || same(o, b) || same(t, b)) continue;
    const aligned = alignLocals(readFileSync(b, 'utf8'), readFileSync(t, 'utf8'));
    if (aligned !== readFileSync(t, 'utf8')) writeFileSync(t, aligned);
  }

  const report = { units: { same: pairs.filter((p) => p[2]).length, changed: pairs.filter((p) => !p[2]).length, added: after.bundle.units.length - pairs.length, removed: before.bundle.units.length - pairs.length },
    taken: 0, merged: 0, added: 0, conflicts: [...conflicts.map((c) => `names: ${c}`)], notes: [] };
  const oursOrder = readFileSync(join(tree, 'code', ORDER), 'utf8').trim().split('\n');
  for (const part of ['code', 'assets', 'include']) {
    const files = new Set([...walk(join(base, part)), ...walk(join(theirs, part))]);
    for (const file of files) {
      if (part === 'code' && file === ORDER) continue;
      if (take.has(`${part}/${file}`) && existsSync(join(theirs, part, file))) {
        cpSync(join(theirs, part, file), join(tree, part, file));
        report.taken++;
        continue;
      }
      mergeFile(join(tree, part, file), join(base, part, file), join(theirs, part, file), report, `${part}/${file}`);
    }
  }
  if (names.release && names.release !== releaseId) swap(tree, oldId, newId);
  const baseOrder = new Set(oldPaths);
  const order = [...paths];
  const position = new Map(order.map((p, i) => [p, i]));
  let anchor = -1;
  const own = [];
  for (const path of oursOrder) {
    if (position.has(path)) anchor = position.get(path);
    else if (!baseOrder.has(path)) own.push([anchor, path]);
  }
  for (const [after_, path] of own.reverse()) order.splice(after_ + 1, 0, path);
  writeFileSync(join(tree, 'code', ORDER), order.filter((p) => existsSync(join(tree, 'code', p))).join('\n') + '\n');
  return { names: nextNames, report };
}

export function carryNames({ names, oldRelease, via = [], newRelease, releaseId }) {
  let from = load(vendorScript(oldRelease));
  let next = names;
  const releases = [...via, newRelease];
  for (const [k, release] of releases.entries()) {
    const to = load(vendorScript(release));
    const id = k === releases.length - 1 ? releaseId : JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
    next = step(from, to, next, id).nextNames;
    from = to;
  }
  return next;
}
