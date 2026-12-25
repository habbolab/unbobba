// Moves the source tree to a new vendor release: the names go to the new build, both releases are imported with them,
// and what changed between the two is merged into the tree.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, step } from './carry.mjs';
import { ORDER, renameMaps, unitPaths } from './import.mjs';
import { moveFiles, walk } from './files.mjs';
import { mergeOrder, mergeTrees } from './merge.mjs';
import { importRelease, vendorScript } from './release.mjs';

export async function update({ tree, names, oldRelease, newRelease, work, releaseId, via = [] }) {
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
    const result = step(from, after, nextNames, id, k === 0);
    nextNames = result.nextNames;
    conflicts.push(...result.conflicts.map((c) => (releases.length > 1 ? `${id}: ${c}` : c)));
    const forward = new Map(result.pairs.map(([x, y, same]) => [x, [y, same]]));
    pairs = pairs.filter(([, y]) => forward.has(y)).map(([x, y, same]) => [x, forward.get(y)[0], same && forward.get(y)[1]]);
  }

  const [base, theirs] = [join(work, 'base'), join(work, 'theirs')];
  rmSync(work, { recursive: true, force: true });
  await importRelease({ release: oldRelease, names, out: base });
  const oldPaths = readFileSync(join(base, 'code', ORDER), 'utf8').trim().split('\n');
  const paths = unitPaths(after.bundle, nextNames, renameMaps(after.source, after.bundle, nextNames).bindings);
  await importRelease({ release: newRelease, names: nextNames, out: theirs, paths });
  const [oldId, newId] = [`"${names.release}"`, `"${releaseId}"`];
  const swap = (dir, from, to) => {
    for (const file of walk(join(dir, 'code')).filter((f) => f.endsWith('.js'))) {
      const text = readFileSync(join(dir, 'code', file), 'utf8');
      if (text.includes(from)) writeFileSync(join(dir, 'code', file), text.replaceAll(from, to));
    }
  };
  const swapped = names.release && names.release !== releaseId;
  if (swapped) swap(theirs, newId, oldId);
  const moves = pairs.map(([a, b]) => [oldPaths[a], paths[b]]).filter(([from, to]) => from !== to);
  for (const root of [base, tree]) moveFiles(join(root, 'code'), moves);
  const moved = new Map(moves);
  const { locals, report } = await mergeTrees({
    tree, base, theirs, locals: Object.fromEntries(Object.entries(names.locals ?? {}).map(([file, fns]) => [moved.get(file) ?? file, fns])),
  });
  if (swapped) swap(tree, oldId, newId);
  mergeOrder(tree, oldPaths, paths);
  for (const [from, to] of moves) report.notes.push(`code/${from} is code/${to} now`);
  if (report.dropped) report.notes.push(`${report.dropped} local names went with the code that used them`);
  const unchanged = pairs.filter(([, , same]) => same).length;
  return {
    names: { ...nextNames, ...(names.locals ? { locals } : {}) },
    report: {
      ...report,
      units: {
        same: unchanged,
        changed: pairs.length - unchanged,
        added: after.bundle.units.length - pairs.length,
        removed: before.bundle.units.length - pairs.length,
      },
      conflicts: [...conflicts.map((c) => `names: ${c}`), ...report.conflicts],
    },
  };
}
