// Changes to a source tree in place: taking new names into it.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as prettier from 'prettier';
import { ORDER, privateNames, readBundle, renameMaps, sourceIds, unitPaths } from './import.mjs';
import { rewrite, takenNames } from './names.mjs';
import { formatNames, mergeProposal } from './propose.mjs';
import { vendorScript } from './release.mjs';
import { PRETTIER } from './render.mjs';

const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => join(f, x)) : [f]));

export async function applyProposal({ tree, namesFile, proposal, release }) {
  const source = vendorScript(release);
  const bundle = readBundle(source);
  const releaseId = JSON.parse(readFileSync(join(release, 'release-manifest.json'), 'utf8')).releaseId;
  const names = existsSync(namesFile) ? JSON.parse(readFileSync(namesFile, 'utf8')) : { release: releaseId, classes: {}, members: {} };
  const taken = takenNames(source, bundle.ast);
  const result = mergeProposal(names, proposal, bundle, taken);
  const given = { ...(proposal.ids ?? {}), ...(result.names.ids ?? {}) };
  const named = renameMaps(source, bundle, { ...result.names, ids: {} }, taken).bindings;
  const ids = sourceIds(bundle, { ...result.names, ids: given }, named);
  result.names.ids = Object.fromEntries([...ids].sort(([a], [b]) => (a < b ? -1 : 1)));
  const [before, after] = [renameMaps(source, bundle, names, taken), renameMaps(source, bundle, result.names, taken)];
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
      const renamed = rewrite(text, { variables, members, strings }, file);
      if (renamed === text) continue;
      writeFileSync(join(code, file), await prettier.format(renamed, PRETTIER));
      files++;
    }
    for (const [key, map] of Object.entries(proposal.privates ?? {})) {
      const vendor = bundle.units.some((u) => u.declared[0] === key) ? key : Object.entries(result.names.classes).find(([, c]) => c.name === key)?.[0];
      const index = bundle.units.findIndex((u) => u.declared[0] === vendor || u.declared.includes(vendor));
      if (index < 0) throw new Error(`privates: no unit for ${key}`);
      const first = bundle.units[index].declared[0];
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
    for (const [from, to] of moves) {
      mkdirSync(dirname(join(code, to)), { recursive: true });
      renameSync(join(code, from), join(code, `${to}.moving`));
    }
    for (const to of moves.values()) renameSync(join(code, `${to}.moving`), join(code, to));
    moved = moves.size;
    const order = readFileSync(join(code, ORDER), 'utf8').split('\n').map((line) => moves.get(line) ?? line);
    writeFileSync(join(code, ORDER), order.join('\n'));
  }
  writeFileSync(namesFile, formatNames(result.names));
  return { classes: result.addedClasses, members: result.addedMembers, files, moved, variables };
}
