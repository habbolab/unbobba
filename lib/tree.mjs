// Changes to a source tree in place: taking new names into it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { moveFiles, walk } from './files.mjs';
import { ORDER, privateNames, readBundle, renameMaps, sourceIds, unitPaths } from './import.mjs';
import { formatIds, renameIds, renameNumbers } from './messages.mjs';
import { rewrite, takenNames } from './names.mjs';
import { formatNames, mergeProposal } from './propose.mjs';
import { vendorScript } from './release.mjs';
import { PRETTIER } from './render.mjs';

const ID_HASH = /^_i[0-9a-f]{14}$/;

// The locals are kept by file and by the class, method or field they are in, so those keys follow the new names.
const rekeyed = (locals, names, paths) => Object.fromEntries(Object.entries(locals).map(([file, fns]) => [
  paths.get(file) ?? file,
  Object.fromEntries(Object.entries(fns).map(([key, entries]) => [key.replace(/[A-Za-z_$][\w$]*/g, (name) => names.get(name) ?? name), entries])),
]));

export async function applyProposal({ tree, namesFile, proposal, release }) {
  const source = vendorScript(release);
  const bundle = readBundle(source);
  const releaseId = JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
  const names = existsSync(namesFile) ? JSON.parse(readFileSync(namesFile, 'utf8')) : { release: releaseId, classes: {}, members: {} };
  const taken = takenNames(source, bundle.ast);
  const before = renameMaps(source, bundle, names, taken);
  const shown = new Map([...before.bindings].map(([vendor, name]) => [name, vendor]));
  const result = mergeProposal(names, proposal, bundle, taken, shown);
  const settled = Object.entries(result.names.ids ?? {}).filter(([, name]) => !ID_HASH.test(name));
  const given = { ...proposal.ids, ...Object.fromEntries(settled) };
  const named = renameMaps(source, bundle, { ...result.names, ids: {} }, taken).bindings;
  const ids = sourceIds(bundle, { ...result.names, ids: given }, named);
  result.names.ids = Object.fromEntries([...ids].sort(([a], [b]) => (a < b ? -1 : 1)));
  const after = renameMaps(source, bundle, result.names, taken);
  const [oldPaths, newPaths] = [unitPaths(bundle, names, before.bindings), unitPaths(bundle, result.names, after.bindings)];
  const variables = new Map([...before.bindings].filter(([vendor, name]) => after.bindings.get(vendor) !== name).map(([vendor, name]) => [name, after.bindings.get(vendor)]));
  const members = new Map(Object.entries(result.names.members).filter(([hash, name]) => (names.members?.[hash] ?? hash) !== name).map(([hash, name]) => [names.members?.[hash] ?? hash, name]));
  const strings = new Map([...members, ...[...ids].filter(([id, name]) => (names.ids?.[id] ?? id) !== name).map(([id, name]) => [names.ids?.[id] ?? id, name])]);
  const code = join(tree, 'code');
  let files = 0;
  let moved = 0;
  if (existsSync(code)) {
    for (const file of walk(code).filter((f) => f.endsWith('.js'))) {
      const text = readFileSync(join(code, file), 'utf8');
      const here = file.endsWith('.worklet.js') ? strings : variables;
      const renamed = renameNumbers(rewrite(text, { variables: here, members, strings }, file), variables);
      if (renamed === text) continue;
      writeFileSync(join(code, file), await prettier.format(renamed, PRETTIER));
      files++;
    }
    for (const file of walk(code).filter((f) => f.endsWith('messageIds.json'))) {
      writeFileSync(join(code, file), formatIds(renameIds(JSON.parse(readFileSync(join(code, file), 'utf8')), variables)));
    }
    for (const [key, map] of Object.entries(proposal.privates ?? {})) {
      const vendor = bundle.units.some((u) => u.binding === key) ? key : Object.entries(result.names.classes).find(([, c]) => c.name === key)?.[0];
      const index = bundle.units.findIndex((u) => u.declared.includes(vendor));
      if (index < 0) throw new Error(`privates: no unit for ${key}`);
      const first = bundle.units[index].binding;
      const current = result.names.privates?.[first] ?? {};
      const byShown = Object.fromEntries(Object.entries(current).map(([v, name]) => [name, v]));
      const rename = {};
      const next = { ...current };
      for (const [shown, name] of Object.entries(map)) {
        const raw = shown.replace(/^#/, '');
        const vendorName = byShown[raw] ?? raw;
        rename[current[vendorName] ?? vendorName] = name.replace(/^#/, '');
        next[vendorName] = name.replace(/^#/, '');
      }
      (result.names.privates ??= {})[first] = next;
      const file = join(code, oldPaths[index]);
      const text = readFileSync(file, 'utf8');
      const renamed = privateNames(text, rename);
      if (renamed !== text) {
        writeFileSync(file, renamed);
        files++;
      }
    }
    const moves = new Map(oldPaths.map((path, i) => [path, newPaths[i]]).filter(([from, to]) => from !== to && existsSync(join(code, from))));
    moveFiles(code, [...moves]);
    moved = moves.size;
    const order = readFileSync(join(code, ORDER), 'utf8').split('\n').map((line) => moves.get(line) ?? line);
    writeFileSync(join(code, ORDER), order.join('\n'));
  }
  if (names.locals) result.names.locals = rekeyed(names.locals, new Map([...variables, ...members]), new Map(oldPaths.map((path, i) => [path, newPaths[i]])));
  writeFileSync(namesFile, formatNames(result.names));
  return { classes: result.addedClasses, members: result.addedMembers, files, moved, variables };
}
