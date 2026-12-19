#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { walk } from './lib/files.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(process.env.OC_REPO ?? join(here, '..', 'openclient'));
const releaseFile = join(here, 'state.json');
const namesFile = join(here, 'names.json');
const src = join(root, 'src');
const work = join(here, '.data');
const vendorRoot = resolve(process.env.OC_VENDOR ?? join(here, 'vendor'));
const PARTS = ['code', 'assets', 'include'];

const USAGE = `usage: node tools.mjs <command>     (works on the repository in OC_REPO, else ../openclient)
  verify                                     prove the import of the vendor release is the vendor's program; list what src/ changes
  patches                                    list the patches marked in src/code
  update <release> [--via <r>,<r>,…]         merge vendor release vendor/<release> into src/; names are carried through
                                             each release of --via in turn (each in vendor/<r>), the merge is one
         [--dry-run]                         merge into a copy in .data/dry-run and change nothing
         [--force]                           run on a src/ with uncommitted changes
  import <release> --out <dir> [--names <f>] a vendor release as an untouched source tree
  names <proposal.json>                      take proposed names into names.json and rename them in src/
  fetch [<site>…]                            unpack the release state.json pins and every new release the sites serve
                                             into vendor/<release>
  protocol <release> [--via <r>,…]           write src/protocols/<release>.json: the ids, hello and key vendor/<release> speaks
  protocols [<dir>]                          write <dir>/<n>.json for the active release, every release a hotel runs now
                                             and every one in vendor/ (default ../gamedata/protocols)`;

const COMMANDS = {
  verify: { operands: [0, 0] },
  patches: { operands: [0, 0] },
  update: { operands: [1, 1], options: ['via', 'dry-run', 'force'] },
  import: { operands: [1, 1], options: ['out', 'names'] },
  names: { operands: [1, 1] },
  fetch: { operands: [0, Infinity] },
  protocol: { operands: [1, 1], options: ['via'] },
  protocols: { operands: [0, 1] },
};
const OPTIONS = { via: { type: 'string' }, out: { type: 'string' }, names: { type: 'string' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' } };

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

let parsed;
try {
  parsed = parseArgs({ options: OPTIONS, allowPositionals: true, strict: true });
} catch (error) {
  fail(`${error.message}\n${USAGE}`);
}
const [command, ...operands] = parsed.positionals;
const flags = parsed.values;
const spec = COMMANDS[command];
if (!spec) fail(USAGE);
const stray = Object.keys(flags).filter((flag) => !spec.options?.includes(flag));
if (stray.length) fail(`${command} takes no --${stray.join(', --')}\n${USAGE}`);
if (operands.length < spec.operands[0] || operands.length > spec.operands[1]) fail(USAGE);
const [operand] = operands;

const state = existsSync(releaseFile) ? JSON.parse(readFileSync(releaseFile, 'utf8')) : {};
const names = () => JSON.parse(readFileSync(namesFile, 'utf8'));
const vendor = (id = state.active) => {
  if (id === undefined) fail(`${releaseFile} names no active release`);
  const dir = join(vendorRoot, String(id));
  if (!existsSync(dir)) fail(`${dir} missing: run node tools.mjs fetch, or unpack the vendor release there`);
  return dir;
};
const releaseIdOf = (dir) => JSON.parse(readFileSync(join(dir, 'release-manifest.json'), 'utf8')).releaseId;
const viaReleases = () => (flags.via ?? '').split(',').filter(Boolean).map((id) => vendor(id));
const writeProtocol = (file, protocol) => writeFileSync(file, JSON.stringify(protocol, null, 1) + '\n');
const counts = (protocol) => `${Object.keys(protocol.events).length} events, ${Object.keys(protocol.composers).length} composers`;

await {
  verify,
  patches,
  update,
  import: importTree,
  names: rename,
  protocol,
  protocols,
  fetch: fetchReleases,
}[command]();

async function verify() {
  const { importRelease, verifyTree } = await import('./lib/release.mjs');
  const pristine = join(work, 'pristine');
  const report = await importRelease({ release: vendor(), names: names(), out: pristine });
  const problems = verifyTree({ release: vendor(), names: names(), tree: pristine });
  if (problems.length) fail(`the import of release ${state.active} is NOT the vendor's:\n${problems.join('\n')}`);
  console.log(`release ${state.active}: ${report.units} code files (${report.named} of ${report.classes} classes named), ${report.bundles} asset bundles: `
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

function uncommitted(cwd, paths) {
  const result = spawnSync('git', ['status', '--porcelain', '--', ...paths], { cwd, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : `${cwd} is not a git checkout`;
}

async function update() {
  const lib = await import('./lib/update.mjs');
  const { formatNames } = await import('./lib/propose.mjs');
  const target = vendor(operand);
  const dry = flags['dry-run'];
  if (!dry && !flags.force) {
    const dirty = [uncommitted(root, ['src']), uncommitted(here, ['names.json', 'state.json'])].filter(Boolean);
    if (dirty.length) {
      fail(`update rewrites src/, names.json and state.json in place and only git can undo it; `
        + `commit first, or pass --force or --dry-run\n${dirty.join('\n')}`);
    }
  }
  const tree = dry ? join(work, 'dry-run') : src;
  if (dry) {
    rmSync(tree, { recursive: true, force: true });
    cpSync(src, tree, { recursive: true });
  }
  const result = await lib.update({
    tree,
    names: names(),
    oldRelease: vendor(),
    newRelease: target,
    work: join(work, 'update'),
    releaseId: releaseIdOf(target),
    via: viaReleases(),
  });
  const { units, taken, merged, added, conflicts, notes } = result.report;
  console.log(`release ${state.active} -> ${operand}: ${units.same} units the same, ${units.changed} changed, ${units.added} added, ${units.removed} removed`);
  console.log(`files: ${taken} taken from the new release, ${merged} merged with our changes, ${added} new`);
  for (const note of notes) console.log(`note: ${note}`);
  const theirPage = (dir) => (existsSync(join(dir, 'habbo-air', 'index.html')) ? readFileSync(join(dir, 'habbo-air', 'index.html'), 'utf8') : '');
  if (theirPage(vendor()) !== theirPage(target)) console.log('note: the vendor changed its start page; see whether src/index.html must follow');
  for (const conflict of conflicts) console.log(`CONFLICT ${conflict}`);
  if (dry) return console.log(`dry run: the merged tree is in ${tree}; src/, names.json and state.json are unchanged`);
  writeFileSync(namesFile, formatNames({ classes: {}, bindings: {}, members: {}, ids: {}, ...result.names }));
  const nativeFile = join(target, 'native-release.json');
  const native = existsSync(nativeFile) ? JSON.parse(readFileSync(nativeFile, 'utf8')) : null;
  const { pinState } = await import('./lib/fetch.mjs');
  const next = pinState(state, operand, native);
  writeFileSync(releaseFile, JSON.stringify(next, null, 1) + '\n');
  if (!next.source) console.log(`note: ${target} has no native-release.json, so state.json pins no source and CI cannot fetch release ${operand}`);
  console.log(`src/, names.json and state.json are on release ${operand}; git restore undoes it`);
  const build = `in ${root}: npm test and npm run build, then live-check.md in ${here}`;
  console.log(conflicts.length ? `${conflicts.length} to settle by hand, then ${build}` : `no conflicts; next: node tools.mjs verify, then ${build}`);
}

async function importTree() {
  if (!flags.out) fail(USAGE);
  const { importRelease } = await import('./lib/release.mjs');
  const given = flags.names ? JSON.parse(readFileSync(flags.names, 'utf8')) : existsSync(namesFile) ? names() : { classes: {}, members: {} };
  console.log(await importRelease({ release: vendor(operand), names: given, out: resolve(flags.out) }));
}

async function rename() {
  const { applyProposal } = await import('./lib/tree.mjs');
  const report = await applyProposal({ tree: src, namesFile, proposal: JSON.parse(readFileSync(operand, 'utf8')), release: vendor() });
  console.log(`${report.classes} classes and ${report.members} members named; ${report.moved} files moved, ${report.files} files changed`);
}

async function namedProtocol(id, via = []) {
  const target = vendor(id);
  const releaseId = releaseIdOf(target);
  let known = names();
  if (String(id) !== String(state.active)) {
    const { carryNames } = await import('./lib/update.mjs');
    known = carryNames({ names: known, oldRelease: vendor(), via, newRelease: target, releaseId });
  }
  const { releaseProtocol } = await import('./lib/protocol.mjs');
  const script = readFileSync(join(target, 'habbo-air', 'HabboAirLauncher.app.js'), 'utf8');
  return { releaseId, ...releaseProtocol({ script, releaseId, names: known }) };
}

async function protocol() {
  const { releaseId, protocol: result, unnamed } = await namedProtocol(operand, viaReleases());
  const file = join(src, 'protocols', `${operand}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeProtocol(file, result);
  console.log(`${file}: ${counts(result)}, hello ${result.hello.type} with ${result.hello.capabilities.length} capabilities`);
  if (unnamed.length) console.log(`in ${releaseId}, without a name of this client (left out): ${unnamed.join(', ')}`);
}

async function protocols() {
  const dir = resolve(operand ?? join(here, '..', 'gamedata', 'protocols'));
  const { liveReleases } = await import('./lib/fetch.mjs');
  vendor();
  const live = Object.values(await liveReleases(undefined, (message) => console.warn(`warning: ${message}`)));
  for (const id of live) {
    const major = id.split('_')[0];
    const have = existsSync(join(vendorRoot, major, 'release-manifest.json')) ? releaseIdOf(join(vendorRoot, major)) : null;
    if (have !== id) console.warn(`warning: a hotel runs ${id}, ${join(vendorRoot, major)} holds ${have ?? 'nothing'}`);
  }
  const fetched = (existsSync(vendorRoot) ? readdirSync(vendorRoot) : []).filter((id) => /^\d+$/.test(id));
  const wanted = [...new Set([String(state.active), ...live.map((id) => id.split('_')[0]), ...fetched])]
    .filter((id) => existsSync(join(vendorRoot, id, 'habbo-air', 'HabboAirLauncher.app.js')))
    .sort((a, b) => a - b);
  mkdirSync(dir, { recursive: true });
  for (const id of wanted) {
    const { protocol: result, unnamed } = await namedProtocol(id);
    writeProtocol(join(dir, `${id}.json`), result);
    console.log(`${id}: ${counts(result)}${unnamed.length ? `, without a name here: ${unnamed.join(', ')}` : ''}`);
  }
}

async function fetchReleases() {
  const { fetchRelease, fetchReleases: run } = await import('./lib/fetch.mjs');
  const failures = [];
  if (state.source) {
    try {
      await fetchRelease({ source: state.source, sha256: state.sha256, into: vendorRoot, log: console.log });
    } catch (error) {
      console.log(`pinned ${state.source}: ${error.message}`);
      failures.push(`pinned ${state.source}`);
    }
  }
  const sites = operands.length ? operands : undefined;
  const { releases, failed } = await run({ into: vendorRoot, sites, keep: new Set([String(state.active)]), log: console.log });
  console.log(`${vendorRoot}: ${releases.join(', ')}`);
  failures.push(...failed);
  if (failures.length) fail(`could not read ${failures.join(', ')}`);
}
