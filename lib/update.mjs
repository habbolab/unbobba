// Moves the source tree to a new vendor release. The old and the new bundle are lined up unit by unit, every name
// the tree uses is carried to what the new build calls it, and each file is merged three ways: the old release as
// imported (base), the tree (ours), the new release as imported with the carried names (theirs).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { alignTokens, alignUnits, likeness, nameVotes, shapeOf, tokenize } from './align.mjs';
import { ORDER, readBundle, renameMaps, sourceIds, unitPaths } from './import.mjs';
import { importRelease, vendorScript } from './release.mjs';
import { takenNames } from './names.mjs';
import { alignLocals } from './locals.mjs';
import { applyStored } from './localnames.mjs';
import { walk } from './files.mjs';

const MAX_MERGE_OUTPUT = 1 << 28;
const TEXT = /\.(js|txt|xml|json|html|webmanifest|css|md)$/;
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
    if (same || oldUnit.declared.length === newUnit.declared.length) {
      oldUnit.declared.forEach((name, i) => assign(newUnit.declared[i], name));
      continue;
    }
    const lined = alignTokens(before.tokens[a], after.tokens[b]);
    const tokens = new Map(lined.map(([i, j]) => [before.tokens[a][i].value, after.tokens[b][j].value]));
    for (const name of oldUnit.declared) if (declaredAfter.has(tokens.get(name))) assign(tokens.get(name), name);
  }
  const conflicts = [];
  const notes = [];
  const carry = (map, target, known) => {
    const used = new Map();
    const namedFirst = [...map].sort(([a], [b]) => Number(!known?.[a]) - Number(!known?.[b]));
    for (const [old, vote] of namedFirst) {
      if (!fallback && !known?.[old]) continue;
      if (used.has(vote.to)) {
        const other = used.get(vote.to);
        const both = known?.[old] && known?.[other] && known[old] !== known[other];
        (both ? conflicts : notes).push(`${old} and ${other} both became ${vote.to}${both ? '' : `, which keeps ${known?.[other] ?? other}`}`);
        continue;
      }
      used.set(vote.to, old);
      target[vote.to] = known?.[old] ?? old;
    }
  };
  for (const [a, b, same] of pairs) {
    const [oldUnit, newUnit] = [before.bundle.units[a], after.bundle.units[b]];
    const known = names.privates?.[oldUnit.declared[0]];
    if (!known || !newUnit.declared[0]) continue;
    const [oldTokens, newTokens] = [before.tokens[a], after.tokens[b]];
    const lined = same ? oldTokens.map((_, i) => [i, i]) : alignTokens(oldTokens, newTokens);
    const map = {};
    for (const [i, j] of lined) {
      const [from, to] = [oldTokens[i], newTokens[j]];
      if (from.kind === 'private' && to?.kind === 'private' && known[from.value]) map[to.value] = known[from.value];
    }
    if (Object.keys(map).length) (next.privates ??= {})[newUnit.declared[0]] = map;
  }
  carry(votes.member, next.members, names.members);
  carry(votes.id, next.ids, names.ids);
  return { next, conflicts, notes };
}

export const load = (source) => {
  const bundle = readBundle(source);
  const tokens = bundle.units.map((u) => tokenize(source.slice(u.start, u.end)));
  return { source, bundle, tokens, shapes: tokens.map(shapeOf) };
};

function merge(ours, base, theirs) {
  const labels = ['-L', 'ours', '-L', 'old release', '-L', 'new release'];
  const result = spawnSync('git', ['merge-file', '-p', '--diff3', ...labels, ours, base, theirs], { encoding: 'utf8', maxBuffer: MAX_MERGE_OUTPUT });
  if (result.status < 0 || result.status > 127 || result.error) throw new Error(`git merge-file failed on ${ours}: ${result.stderr}`);
  return { text: result.stdout, conflicts: result.status };
}

const PATCH_START = /^\s*\/\/ patch (\S+)$/;

// A conflict whose side here is the old release with whole patches before or after it is settled as the new release
// with the same patches around it.
export function settlePatchEdges(text) {
  let settled = 0;
  const hunk = /^<<<<<<< ours\n([\s\S]*?)^\|\|\|\|\|\|\| old release\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> new release\n/gm;
  const result = text.replace(hunk, (whole, ours, base, theirs) => {
    const lines = ours.split('\n').slice(0, -1);
    const endOf = (i) => {
      const id = lines[i]?.match(PATCH_START)?.[1];
      return id ? lines.findIndex((line, j) => j > i && line.trim() === `// end patch ${id}`) : -1;
    };
    let from = 0;
    for (let end = endOf(from); end >= 0; end = endOf(from)) from = end + 1;
    let to = lines.length;
    for (let start = from; start < to; start++) {
      if (endOf(start) === to - 1) [to, start] = [start, from - 1];
    }
    const middle = lines.slice(from, to).join('\n') + (to > from ? '\n' : '');
    if (from === 0 && to === lines.length) return whole;
    if (middle !== base) return whole;
    settled++;
    const around = (part) => (part.length ? `${part.join('\n')}\n` : '');
    return `${around(lines.slice(0, from))}${theirs}${around(lines.slice(to))}`;
  });
  return { text: result, settled };
}

const same = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));

function mergeFile(ours, base, theirs, report, label) {
  const [hasOurs, hasBase, hasTheirs] = [existsSync(ours), existsSync(base), existsSync(theirs)];
  let aligned;
  const unchanged = () => {
    if (same(ours, base)) return true;
    if (!ours.endsWith('.js')) return false;
    const text = readFileSync(base, 'utf8');
    aligned ??= alignLocals(text, readFileSync(ours, 'utf8'));
    return aligned === text;
  };
  if (!hasTheirs) {
    if (!hasOurs) return;
    if (!hasBase) return;
    if (unchanged()) rmSync(ours);
    else report.conflicts.push(`${label}: removed by the new release, changed here (left in place)`);
    return;
  }
  if (!hasOurs) {
    if (hasBase) return void report.notes.push(`${label}: removed here, still in the new release (left out)`);
    mkdirSync(dirname(ours), { recursive: true });
    cpSync(theirs, ours);
    report.added++;
    return;
  }
  if (same(theirs, ours) || (hasBase && same(theirs, base))) return;
  if (hasBase && unchanged()) {
    cpSync(theirs, ours);
    report.taken++;
    return;
  }
  if (!hasBase || !TEXT.test(ours)) return void report.conflicts.push(`${label}: changed here and by the new release (left as it is here)`);
  if (aligned) writeFileSync(ours, aligned);
  const merged = merge(ours, base, theirs);
  const { text, settled } = merged.conflicts ? settlePatchEdges(merged.text) : { text: merged.text, settled: 0 };
  writeFileSync(ours, text);
  const left = merged.conflicts - settled;
  if (left) report.conflicts.push(`${label}: ${left} conflict(s) marked in the file`);
  else report.merged++;
}

const TABLE = (tokens) => tokens.filter((t) => t.shape === '.composers').length > TABLE_MIN_ENTRIES;

// In every unit that did not change, each outside variable it uses votes for the variable at the same place in the
// new build. A name carries when one candidate has more than twice the votes of the next.
function usageVotes(before, after, pairs) {
  const tally = new Map();
  for (const [a, b, same] of pairs) {
    if (!same) continue;
    const own = new Set(before.bundle.units[a].declared);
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
export function anchored(before, after, pairs) {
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
  const { next, conflicts, notes } = carriedNames(before, after, pairs, oldMaps, names, classes, fallback);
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
  return { pairs, nextNames, conflicts, notes };
}

export async function update({ tree, names, oldRelease, newRelease, work, releaseId, take = new Set(), via = [] }) {
  const before = load(vendorScript(oldRelease));
  let after = before;
  let nextNames = names;
  let pairs = before.bundle.units.map((_, i) => [i, i, true]);
  const conflicts = [];
  const nameNotes = [];
  const releases = [...via, newRelease];
  for (const [k, release] of releases.entries()) {
    const from = after;
    after = load(vendorScript(release));
    const id = k === releases.length - 1 ? releaseId : JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
    const result = step(from, after, nextNames, id, k === 0);
    nextNames = result.nextNames;
    conflicts.push(...result.conflicts.map((c) => (releases.length > 1 ? `${id}: ${c}` : c)));
    nameNotes.push(...result.notes.map((c) => `names: ${releases.length > 1 ? `${id}: ` : ''}${c}`));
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

  const unchangedUnits = pairs.filter(([, , same]) => same).length;
  const report = {
    units: {
      same: unchangedUnits,
      changed: pairs.length - unchangedUnits,
      added: after.bundle.units.length - pairs.length,
      removed: before.bundle.units.length - pairs.length,
    },
    taken: 0,
    merged: 0,
    added: 0,
    conflicts: conflicts.map((c) => `names: ${c}`),
    notes: nameNotes,
  };
  const locals = names.locals ?? {};
  for (const [file, entries] of Object.entries(locals)) {
    const path = join(tree, 'code', file);
    if (!existsSync(path)) continue;
    const result = await applyStored(readFileSync(path, 'utf8'), entries, 'unname');
    if (result.ok) writeFileSync(path, result.text);
  }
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
  const keptLocals = {};
  let dropped = 0;
  for (const [file, entries] of Object.entries(locals)) {
    const path = join(tree, 'code', file);
    if (!existsSync(path)) {
      dropped += Object.values(entries).reduce((n, map) => n + Object.keys(map).length, 0);
      continue;
    }
    const text = readFileSync(path, 'utf8');
    if (/^<{7} /m.test(text)) {
      keptLocals[file] = entries;
      report.notes.push(`code/${file}: settle the conflict, then node tools.mjs locals ${file} names its locals again`);
      continue;
    }
    const result = await applyStored(text, entries);
    if (!result.ok) {
      keptLocals[file] = entries;
      report.notes.push(`code/${file}: its local names could not be applied provably; left without them`);
      continue;
    }
    writeFileSync(path, result.text);
    const gone = new Set(result.stale.map((s) => `${s.fnKey}\n${s.key}`));
    for (const [fnKey, map] of Object.entries(entries)) {
      for (const [key, name] of Object.entries(map)) {
        if (gone.has(`${fnKey}\n${key}`)) dropped++;
        else ((keptLocals[file] ??= {})[fnKey] ??= {})[key] = name;
      }
    }
  }
  if (dropped) report.notes.push(`${dropped} local names no longer apply and are dropped`);
  if (Object.keys(locals).length) nextNames.locals = keptLocals;
  const baseOrder = new Set(oldPaths);
  const order = [...paths];
  const position = new Map(order.map((p, i) => [p, i]));
  let anchor = -1;
  const own = [];
  for (const path of oursOrder) {
    if (position.has(path)) anchor = position.get(path);
    else if (!baseOrder.has(path)) own.push([anchor, path]);
  }
  for (const [anchorIndex, path] of own.reverse()) order.splice(anchorIndex + 1, 0, path);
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
    next = step(from, to, next, id, k === 0).nextNames;
    from = to;
  }
  return next;
}
