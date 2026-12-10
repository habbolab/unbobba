#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(process.env.OC_REPO ?? join(here, '..', 'openclient'));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const releaseFile = join(here, 'state.json');
const namesFile = join(here, 'names.json');
const release = JSON.parse(readFileSync(releaseFile, 'utf8'));
const BRAND = 'openclient';
const lastBuild = release.name ?? `${BRAND}.0000.00.00.0`;
const defaultOut = join(root, 'release', lastBuild);
let name = lastBuild;
const today = () => {
  const now = new Date();
  return process.env.OC_BUILD_DAY ?? [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('.');
};
const commit = () => {
  const git = (...command) => spawnSync('git', ['-C', root, ...command], { encoding: 'utf8' });
  const head = git('rev-parse', '--short', 'HEAD');
  if (head.status !== 0 || !head.stdout.trim()) return '';
  return `${head.stdout.trim()}${git('status', '--porcelain', '--', '.', ':(exclude)src/release.json').stdout.trim() ? '+' : ''}`;
};
const src = join(root, 'src');
const work = join(here, '.data');
const CLIENT_FORMAT = 1;
const PARTS = ['code', 'assets', 'include'];

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const names = () => JSON.parse(readFileSync(namesFile, 'utf8'));
const vendor = (id = release.active) => {
  const dir = join(process.env.OC_VENDOR ?? join(here, 'vendor'), String(id));
  if (!existsSync(dir)) fail(`${dir} missing: unpack the vendor release there first`);
  return dir;
};
const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => join(f, x)) : [f])) : []);

const WITH_VALUE = ['--out', '--names', '--with', '--without', '--via', '--protocol', '--gamedata'];
const command = args.find((a, i) => !a.startsWith('--') && !WITH_VALUE.includes(args[i - 1]));
const operand = args.filter((a, i) => !a.startsWith('--') && !WITH_VALUE.includes(args[i - 1]))[1];
const USAGE = `usage: node tools.mjs <command>     (works on the repository in OC_REPO, else ../openclient)
  verify                                     prove the import of the vendor release is the vendor's program; list what src/ changes
  patches                                    list the patches marked in src/code
  update <release> [--via <r>,<r>,…]         merge vendor release vendor/<release> into src/; names are carried through
                                             each release of --via in turn (each in vendor/<r>), the merge is one
  import <release> --out <dir>               a vendor release as an untouched source tree
  names <proposal.json>                      take proposed names into names.json and rename them in src/
  fetch [<site>…]                            unpack every new release the sites serve into vendor/<release>
  protocol <release> [--via <r>,…]          write src/protocols/<release>.json: the ids, hello and key vendor/<release> speaks
  protocols [<dir>]                          write <dir>/<n>.json for the active release, every release a hotel runs now and every one in vendor/
                                             (default ../gamedata/protocols)`;

if (command === 'verify') await verify();
else if (command === 'patches') patches();
else if (command === 'update') await update();
else if (command === 'import') await importTree();
else if (command === 'names') await rename();
else if (command === 'protocol') await protocol();
else if (command === 'protocols') await protocols();
else if (command === 'fetch') await fetchReleases();
else fail(USAGE);


async function verify() {
  const { importRelease, verifyTree } = await import('./lib/release.mjs');
  const pristine = join(work, 'pristine');
  const report = await importRelease({ release: vendor(), names: names(), out: pristine });
  const problems = verifyTree({ release: vendor(), names: names(), tree: pristine });
  if (problems.length) fail(`the import of release ${release.active} is NOT the vendor's:\n${problems.join('\n')}`);
  console.log(`release ${release.active}: ${report.units} code files (${report.named} of ${report.classes} classes named), ${report.bundles} asset bundles: `
    + `compiled back they are the vendor's program and bundles (${report.membersKept} members kept in the vendor's own form)`);
  const parts = (tree) => new Set(PARTS.flatMap((part) => walk(join(tree, part)).map((f) => join(part, f))));
  const [ours, theirs] = [parts(src), parts(pristine)];
  const changed = [...ours].filter((f) => theirs.has(f) && !readFileSync(join(src, f)).equals(readFileSync(join(pristine, f))));
  const added = [...ours].filter((f) => !theirs.has(f));
  const removed = [...theirs].filter((f) => !ours.has(f));
  console.log(`src/ against it: ${changed.length} changed, ${added.length} added, ${removed.length} removed`);
  for (const [mark, list] of [['~', changed], ['+', added], ['-', removed]]) for (const f of list.sort()) console.log(`  ${mark} ${f}`);
}

function patches() {
  const found = new Map();
  for (const file of walk(join(src, 'code')).filter((f) => f.endsWith('.js'))) {
    for (const match of readFileSync(join(src, 'code', file), 'utf8').matchAll(/^\s*\/\/ patch ([\w.-]+)/gm)) {
      (found.get(match[1]) ?? found.set(match[1], new Set()).get(match[1])).add(file);
    }
  }
  for (const [id, files] of [...found].sort()) console.log(`${id}\n  ${[...files].sort().join('\n  ')}`);
  console.log(`${found.size} patches`);
}

async function update() {
  if (!operand) fail(USAGE);
  const lib = await import('./lib/update.mjs');
  const { formatNames } = await import('./lib/propose.mjs');
  const target = vendor(operand);
  const releaseId = JSON.parse(readFileSync(join(target, 'release-manifest.json'), 'utf8')).releaseId;
  const via = (option('--via') ?? '').split(',').filter(Boolean).map((id) => vendor(id));
  const result = await lib.update({ tree: src, names: names(), oldRelease: vendor(), newRelease: target, work: join(work, 'update'), releaseId, via });
  writeFileSync(namesFile, formatNames({ classes: {}, bindings: {}, members: {}, ids: {}, ...result.names }));
  writeFileSync(releaseFile, JSON.stringify({ ...release, active: String(operand) }, null, 1) + '\n');
  const { units, taken, merged, added, conflicts, notes } = result.report;
  console.log(`release ${release.active} -> ${operand}: ${units.same} units the same, ${units.changed} changed, ${units.added} added, ${units.removed} removed`);
  console.log(`files: ${taken} taken from the new release, ${merged} merged with our changes, ${added} new`);
  for (const note of notes) console.log(`note: ${note}`);
  const theirPage = (dir) => (existsSync(join(dir, 'habbo-air', 'index.html')) ? readFileSync(join(dir, 'habbo-air', 'index.html'), 'utf8') : '');
  if (theirPage(vendor()) !== theirPage(target)) console.log('note: the vendor changed its start page; see whether src/index.html must follow');
  for (const conflict of conflicts) console.log(`CONFLICT ${conflict}`);
  console.log(conflicts.length ? `${conflicts.length} to settle by hand, then: node tools.mjs build` : 'no conflicts; next: node tools.mjs verify && node tools.mjs build');
}

async function importTree() {
  const out = option('--out');
  if (!operand || !out) fail(USAGE);
  const { importRelease } = await import('./lib/release.mjs');
  const given = option('--names') ? JSON.parse(readFileSync(option('--names'), 'utf8')) : existsSync(namesFile) ? names() : { classes: {}, members: {} };
  console.log(await importRelease({ release: vendor(operand), names: given, out: resolve(out) }));
}


async function rename() {
  if (!operand) fail(USAGE);
  const { applyProposal } = await import('./lib/tree.mjs');
  const report = await applyProposal({ tree: src, namesFile, proposal: JSON.parse(readFileSync(operand, 'utf8')), release: vendor() });
  console.log(`${report.classes} classes and ${report.members} members named; ${report.moved} files moved, ${report.files} files changed`);
}





async function protocol() {
  if (!operand) fail('usage: node tools.mjs protocol <release> [--via <r>,<r>,…], the release unpacked in vendor/<release>');
  const target = vendor(operand);
  const releaseId = JSON.parse(readFileSync(join(target, 'release-manifest.json'), 'utf8')).releaseId;
  let known = names();
  if (String(operand) !== String(release.active)) {
    const { carryNames } = await import('./lib/update.mjs');
    const via = (option('--via') ?? '').split(',').filter(Boolean).map((id) => vendor(id));
    known = carryNames({ names: known, oldRelease: vendor(), via, newRelease: target, releaseId });
  }
  const { releaseProtocol } = await import('./lib/protocol.mjs');
  const script = readFileSync(join(target, 'habbo-air', 'HabboAirLauncher.app.js'), 'utf8');
  const result = releaseProtocol({ script, releaseId, names: known });
  const file = join(src, 'protocols', `${operand}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(result.protocol, null, 1) + '\n');
  const count = (kind) => Object.keys(result.protocol[kind]).length;
  console.log(`${file}: ${count('events')} events, ${count('composers')} composers, hello ${result.protocol.hello.type} with ${result.protocol.hello.capabilities.length} capabilities`);
  if (result.unnamed.length) console.log(`in ${releaseId}, without a name of this client (left out): ${result.unnamed.join(', ')}`);
}

async function protocols() {
  const dir = resolve(operand ?? join(here, '..', 'gamedata', 'protocols'));
  const { carryNames } = await import('./lib/update.mjs');
  const { releaseProtocol } = await import('./lib/protocol.mjs');
  const { liveReleases } = await import('./lib/fetch.mjs');
  const live = new Set(Object.values(await liveReleases()).map((id) => id.split('_')[0]));
  const fetched = readdirSync(join(here, 'vendor')).filter((id) => /^\d+$/.test(id));
  const wanted = [...new Set([String(release.active), ...live, ...fetched])].filter((id) => existsSync(join(here, 'vendor', id, 'habbo-air', 'HabboAirLauncher.app.js'))).sort((a, b) => a - b);
  mkdirSync(dir, { recursive: true });
  for (const id of wanted) {
    const target = vendor(id);
    const releaseId = JSON.parse(readFileSync(join(target, 'release-manifest.json'), 'utf8')).releaseId;
    const known = id === String(release.active) ? names() : carryNames({ names: names(), oldRelease: vendor(), via: [], newRelease: target, releaseId });
    const script = readFileSync(join(target, 'habbo-air', 'HabboAirLauncher.app.js'), 'utf8');
    const result = releaseProtocol({ script, releaseId, names: known });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(result.protocol, null, 1) + '\n');
    console.log(`${id}: ${Object.keys(result.protocol.events).length} events, ${Object.keys(result.protocol.composers).length} composers${result.unnamed.length ? `, without a name here: ${result.unnamed.join(', ')}` : ''}`);
  }
}

async function fetchReleases() {
  const { fetchReleases: run } = await import('./lib/fetch.mjs');
  const sites = args.filter((a, i) => !a.startsWith('--') && !WITH_VALUE.includes(args[i - 1])).slice(1);
  const into = process.env.OC_VENDOR ?? join(here, 'vendor');
  const found = await run({ into, sites: sites.length ? sites : undefined, log: console.log });
  console.log(`${into}: ${found.join(', ')}`);
}
