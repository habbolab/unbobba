// Changes to a source tree in place: taking new names into it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { moveFiles, walk } from './files.mjs';
import { ORDER, privateNames, readBundle, renameMaps, sourceIds, unitPaths } from './import.mjs';
import { formatIds, renameIds, renameNumbers } from './messages.mjs';
import { ID_HASH, rewrite, takenNames } from './names.mjs';
import { mergeProposal } from './propose.mjs';
import { vendorScript } from './release.mjs';
import { PRETTIER } from './render.mjs';

// The locals are kept by file and by the class, method or field they are in, so those keys follow the new names.
const rekeyed = (locals, names, paths) =>
  Object.fromEntries(
    Object.entries(locals).map(([file, fns]) => [
      paths.get(file) ?? file,
      Object.fromEntries(
        Object.entries(fns).map(([key, entries]) => [
          key.replace(/[A-Za-z_$][\w$]*/g, (name) => names.get(name) ?? name),
          entries,
        ]),
      ),
    ]),
  );

// The names of private fields a proposal gives, by the class as it is shown or its variable: what to rename in the
// class's own file, and the names to keep.
function privateRenames(proposed, bundle, names) {
  const variableOf = (key) => Object.entries(names.classes).find(([, entry]) => entry.name === key)?.[0] ?? key;
  return Object.entries(proposed ?? {}).map(([key, map]) => {
    const index = bundle.units.findIndex((unit) => unit.declared.includes(variableOf(key)));
    if (index < 0) throw new Error(`privates: this release has no class ${key}`);
    const { binding } = bundle.units[index];
    const known = { ...names.privates?.[binding] };
    const vendorOf = new Map(Object.entries(known).map(([vendor, name]) => [name, vendor]));
    const rename = {};
    for (const [shown, name] of Object.entries(map).map((entry) => entry.map((each) => each.replace(/^#/, '')))) {
      known[vendorOf.get(shown) ?? shown] = name;
      rename[shown] = name;
    }
    return { index, binding, known, rename };
  });
}

const changedNames = (olds, news) =>
  [...news].map(([vendor, name]) => [olds.get(vendor) ?? vendor, name]).filter(([from, to]) => from !== to);
const mapOf = (object) => new Map(Object.entries(object ?? {}));

// The files of a tree the renames change, with their new text.
async function renamedFiles(code, { variables, members, strings }) {
  const changed = new Map();
  for (const file of walk(code)) {
    if (!file.endsWith('.js') && !file.endsWith('messageIds.json')) continue;
    const text = readFileSync(join(code, file), 'utf8');
    if (file.endsWith('.json')) {
      const next = formatIds(renameIds(JSON.parse(text), variables));
      if (next !== text) changed.set(file, next);
      continue;
    }
    const inFile = file.endsWith('.worklet.js') ? strings : variables;
    const renamed = renameNumbers(rewrite(text, { variables: inFile, members, strings }, file), variables);
    if (renamed !== text) changed.set(file, await prettier.format(renamed, PRETTIER));
  }
  return changed;
}

// Takes a proposal into names.json and the tree. Nothing is written before all of it is known to fit.
export async function applyProposal({ tree, names, proposal, release }) {
  const source = vendorScript(release);
  const bundle = readBundle(source);
  const taken = takenNames(source, bundle.ast);
  const before = renameMaps(source, bundle, names, taken);
  const shown = new Map([...before.bindings].map(([vendor, name]) => [name, vendor]));
  const { names: next, addedClasses, addedMembers, skipped } = mergeProposal(names, proposal, bundle, taken, shown);

  const settled = Object.entries(next.ids ?? {}).filter(([, name]) => !ID_HASH.test(name));
  const { bindings } = renameMaps(source, bundle, { ...next, ids: {} }, taken);
  const ids = sourceIds(bundle, { ...next, ids: { ...proposal.ids, ...Object.fromEntries(settled) } }, bindings);
  next.ids = Object.fromEntries([...ids].sort(([a], [b]) => (a < b ? -1 : 1)));
  const after = renameMaps(source, bundle, next, taken);
  const privates = privateRenames(proposal.privates, bundle, next);

  const variables = new Map(changedNames(before.bindings, after.bindings));
  const members = new Map(changedNames(mapOf(names.members), mapOf(next.members)));
  const strings = new Map([...members, ...changedNames(mapOf(names.ids), ids)]);
  const [oldPaths, newPaths] = [unitPaths(bundle, names, before.bindings), unitPaths(bundle, next, after.bindings)];
  const pathOf = new Map(oldPaths.map((path, i) => [path, newPaths[i]]));

  const code = join(tree, 'code');
  const changed = await renamedFiles(code, { variables, members, strings });
  for (const { index, binding, known, rename } of privates) {
    const file = oldPaths[index];
    changed.set(file, privateNames(changed.get(file) ?? readFileSync(join(code, file), 'utf8'), rename));
    (next.privates ??= {})[binding] = known;
  }
  if (names.locals) next.locals = rekeyed(names.locals, new Map([...variables, ...members]), pathOf);

  for (const [file, text] of changed) writeFileSync(join(code, file), text);
  const moves = [...pathOf].filter(([from, to]) => from !== to && existsSync(join(code, from)));
  moveFiles(code, moves);
  const order = readFileSync(join(code, ORDER), 'utf8')
    .split('\n')
    .map((path) => pathOf.get(path) ?? path);
  writeFileSync(join(code, ORDER), order.join('\n'));
  return {
    names: next,
    classes: addedClasses,
    members: addedMembers,
    files: changed.size,
    moved: moves.length,
    skipped,
  };
}
