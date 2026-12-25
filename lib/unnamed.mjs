// What the source still calls by a name of the vendor's build: hashed members and ids, top-level variables and locals.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { walk } from './files.mjs';
import { readBundle, renameMaps, unitPaths } from './import.mjs';
import { unnamedLocals } from './locals.mjs';
import { vendorScript } from './release.mjs';
import { analyze } from './scope.mjs';

const HASHED = /(?<![\w$])_?[ri][0-9a-f]{14}(?![\w$])/g;
const OWN = /^openclient\//;
const PROGRAM_VARIABLE = /^var ([\w$]{1,3}) = /gm;

function unnamedVariables(release, names) {
  const source = vendorScript(release);
  const bundle = readBundle(source);
  const { bindings } = renameMaps(source, bundle, names);
  const helpers = new Set(Object.values(bundle.helpers));
  const paths = unitPaths(bundle, names, bindings);
  return bundle.units.flatMap((unit, i) =>
    unit.declared
      .filter((variable) => !helpers.has(variable) && bindings.get(variable).startsWith('__'))
      .map((variable) => ({ kind: 'variable', file: paths[i], name: bindings.get(variable), vendor: variable })),
  );
}

export function findUnnamed({ tree, release, names }) {
  const code = join(tree, 'code');
  const found = unnamedVariables(release, names);
  const seen = new Set();
  for (const file of walk(code)
    .filter((f) => f.endsWith('.js') && !OWN.test(f))
    .sort()) {
    const text = readFileSync(join(code, file), 'utf8');
    for (const [name] of text.matchAll(HASHED)) {
      if (!seen.has(name))
        found.push({ kind: name.startsWith('_i') ? 'id' : name.startsWith('_') ? 'member' : 'local', file, name });
      seen.add(name);
    }
    if (file.endsWith('.worklet.js'))
      for (const [, name] of text.matchAll(PROGRAM_VARIABLE)) found.push({ kind: 'variable', file, name });
    for (const local of unnamedLocals(analyze(text), names.locals?.[file])) {
      found.push({
        kind: 'local',
        file,
        function: local.fnKey,
        line: local.binding.identifier.loc.start.line,
        name: local.name,
      });
    }
  }
  return found;
}
