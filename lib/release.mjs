// A vendor release folder to a source tree: the code and the asset bundles as folders.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decodeStrings } from './decode.mjs';
import { unscramble } from './unscramble.mjs';
import { sameBundle, unpack } from './assets.mjs';
import { assemble } from './compile.mjs';
import { importBundle } from './import.mjs';
import { sameProgram } from './verify.mjs';

const PAGE = 'habbo-air';
export const SCRIPT = 'HabboAirLauncher.app.js';
const BUNDLES = [['generated', 'assets'], ['local_include', 'include']];

const bundleDir = (file) => file.replace(/\.hab$/, '').replace(/^habbo-/, '');

const scripts = new Map();
// The vendor's program without what its build scrambles.
export function vendorScript(release) {
  const file = join(release, PAGE, SCRIPT);
  if (!scripts.has(file)) scripts.set(file, unscramble(decodeStrings(readFileSync(file, 'utf8')).text));
  return scripts.get(file);
}

export async function importRelease({ release, names, out, paths }) {
  const report = await importBundle({ source: vendorScript(release), names, out, paths });
  let bundles = 0;
  for (const [from, to] of BUNDLES) {
    rmSync(join(out, to), { recursive: true, force: true });
    if (!existsSync(join(release, from))) continue;
    for (const file of readdirSync(join(release, from)).filter((f) => f.endsWith('.hab'))) {
      unpack(readFileSync(join(release, from, file)), join(out, to, bundleDir(file)));
      bundles++;
    }
  }
  return { ...report, bundles };
}

export function verifyTree({ release, names, tree }) {
  const problems = [];
  const program = sameProgram(vendorScript(release), assemble(join(tree, 'code'), names));
  if (program) problems.push(`code differs at ${program.at}:\n  vendor: ${program.vendor}\n  ours:   ${program.ours}`);
  for (const [from, to] of BUNDLES) {
    if (!existsSync(join(release, from))) continue;
    for (const file of readdirSync(join(release, from)).filter((f) => f.endsWith('.hab'))) {
      const difference = sameBundle(readFileSync(join(release, from, file)), join(tree, to, bundleDir(file)));
      if (difference) problems.push(`${from}/${file}: ${difference}`);
    }
  }
  return problems;
}
