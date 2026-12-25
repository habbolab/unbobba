// The commands of unbobba.mjs. Each takes its arguments and flags, prints what it did, and throws a Failure when it
// could not.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { as3Index, typeName } from './as3.mjs';
import { carryNames } from './carry.mjs';
import { fetchListed, fetchRelease, fetchReleases, liveReleases, newestOf } from './fetch.mjs';
import { walk } from './files.mjs';
import { patchMarks } from './merge.mjs';
import { nameAsProposed, nameByRules } from './name-locals.mjs';
import { formatNames } from './propose.mjs';
import { releaseProtocol } from './protocol.mjs';
import { importRelease, pageOf, scriptOf, verifyTree } from './release.mjs';
import { checkReleaseId, findRelease, listReleases, majorOf, nativeOf, releaseIdOf } from './releases.mjs';
import { applyProposal } from './tree.mjs';
import { findUnnamed } from './unnamed.mjs';
import { update as updateTree } from './update.mjs';
import { canonical } from './verify.mjs';

export class Failure extends Error {}
export class UsageError extends Error {}

const here = resolve(process.env.UNBOBBA_HOME ?? fileURLToPath(new URL('..', import.meta.url)));
const repo = resolve(process.env.OC_REPO ?? join(here, '..', 'openclient'));
const vendorRoot = resolve(process.env.OC_VENDOR ?? join(here, 'vendor'));
const stateFile = join(here, 'state.json');
const namesFile = join(here, 'names.json');
const work = join(here, '.data');
const src = join(repo, 'src');
const PARTS = ['code', 'assets', 'include'];
const HELLO = /"(\d+_classic-js-\w+)"/g;

const log = console.log;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const readNames = () => readJson(namesFile);
const saveNames = (names) => writeFileSync(namesFile, formatNames(names));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);
const splitList = (list) => (list ?? '').split(',').filter(Boolean);

function vendor(release) {
  const dir = findRelease(vendorRoot, release);
  if (!dir) throw new Failure(`release ${release} is not in ${vendorRoot}: run node unbobba.mjs fetch`);
  return dir;
}

// The release src/ and names.json are on, by its full id.
function activeRelease() {
  const { release } = readJson(stateFile);
  const named = readNames().release;
  if (release !== named) throw new Failure(`state.json is on ${release} and names.json on ${named}`);
  return vendor(release);
}

function sourceTree() {
  if (!existsSync(join(src, 'code'))) throw new Failure(`${src} has no source: clone openclient there, or set OC_REPO`);
  return src;
}

const sourceFiles = () => walk(join(sourceTree(), 'code')).filter((file) => file.endsWith('.js'));

// The two repositories go together, so src/ must say it is the release names.json names.
function checkTree() {
  const { release } = readNames();
  const said = sourceFiles().flatMap((file) =>
    [...readFileSync(join(src, 'code', file), 'utf8').matchAll(HELLO)].map((m) => m[1]),
  );
  if (said.length && !said.includes(release)) throw new Failure(`src/ is on ${said[0]} and names.json on ${release}`);
}

export async function fetch(sites, flags) {
  const { release, source, sha256 } = readJson(stateFile);
  const failures = [];
  mkdirSync(vendorRoot, { recursive: true });
  if (source) {
    try {
      await fetchRelease({ source, release, sha256, into: vendorRoot, log });
    } catch (error) {
      log(`pinned ${source}: ${error.message}`);
      failures.push(`pinned ${source}`);
    }
  }
  const { releases, failed } = await fetchReleases({ into: vendorRoot, sites: sites.length ? sites : undefined, log });
  failures.push(...failed);
  if (flags.release && !releases.includes(flags.release)) {
    const list = process.env.UNBOBBA_RELEASES;
    releases.push(await fetchListed({ release: checkReleaseId(flags.release), list, into: vendorRoot, log }));
  }
  log(`${vendorRoot}: ${releases.join(', ')}`);
  if (failures.length) throw new Failure(`could not read ${failures.join(', ')}`);
}

// Adds the releases on disk to a list of releases, so they can be fetched when no site serves them any more.
export function releases([file]) {
  const known = existsSync(file) ? readJson(file) : {};
  const added = listReleases(vendorRoot).filter((id) => !known[id] && nativeOf(vendor(id))?.source);
  for (const id of added) {
    const { source, clientAsar } = nativeOf(vendor(id));
    known[id] = { source, sha256: clientAsar?.sha256 };
  }
  if (added.length) writeJson(file, known);
  log(`added: ${added.join(', ') || 'none'}`);
}

const warn = (message) => log(`warning: ${message}`);

// The newest release any site serves: the highest number, and of two builds with one number the sandbox's. An older
// number than src/ is on is never newer.
const latestRelease = async (active, report = warn) =>
  newestOf(Object.values(await liveReleases(undefined, report)), active);

function uncommitted(cwd, paths) {
  const result = spawnSync('git', ['status', '--porcelain', '--', ...paths], { cwd, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : `${cwd} is not a git checkout`;
}

function copyParts(from, to) {
  for (const part of PARTS) {
    rmSync(join(to, part), { recursive: true, force: true });
    if (existsSync(join(from, part))) cpSync(join(from, part), join(to, part), { recursive: true });
  }
}

function checkCommitted() {
  const dirty = [uncommitted(repo, ['src']), uncommitted(here, ['names.json', 'state.json'])].filter(Boolean);
  if (!dirty.length) return;
  throw new Failure(
    `update rewrites src/, names.json and state.json and only git can undo it; commit first, or pass --force or --dry-run\n${dirty.join('\n')}`,
  );
}

function printReport(from, to, { units, taken, merged, added, conflicts, notes }) {
  log(
    `release ${from} -> ${to}: ${units.same} units the same, ${units.changed} changed, ${units.added} added, ${units.removed} removed`,
  );
  log(`files: ${taken} taken from the new release, ${merged} merged with our changes, ${added.length} new`);
  for (const note of notes) log(`note: ${note}`);
  for (const conflict of conflicts) log(`CONFLICT ${conflict}`);
}

export async function latest() {
  log(await latestRelease(readJson(stateFile).release, console.error));
}

// The merge is made in a copy, which takes the place of src/ only when it is done.
export async function update([wanted], flags) {
  const oldRelease = activeRelease();
  const active = releaseIdOf(oldRelease);
  const newRelease = vendor(wanted === 'latest' ? await latestRelease(active) : wanted);
  const next = releaseIdOf(newRelease);
  if (next === active) return log(`src/ is on ${active} already`);
  checkTree();
  if (!flags['dry-run'] && !flags.force) checkCommitted();

  const tree = join(work, 'tree');
  copyParts(src, tree);
  const via = splitList(flags.via).map(vendor);
  const result = await updateTree({
    tree,
    names: readNames(),
    oldRelease,
    newRelease,
    work: join(work, 'update'),
    via,
  });
  if (pageOf(oldRelease) !== pageOf(newRelease))
    result.report.notes.push('the vendor changed its start page; see whether src/index.html must follow');
  printReport(active, next, result.report);
  if (result.report.conflicts.length) process.exitCode = 2;
  if (flags['dry-run'])
    return log(`dry run: the merged tree is in ${tree}; src/, names.json and state.json are unchanged`);

  copyParts(tree, src);
  saveNames(result.names);
  const native = nativeOf(newRelease);
  writeJson(stateFile, {
    release: next,
    ...(native?.source ? { source: native.source, sha256: native.clientAsar?.sha256 } : {}),
  });
  if (!native?.source)
    log(`note: ${next} has no native-release.json, so state.json pins no source and CI cannot fetch it`);
  log(`src/, names.json and state.json are on ${next}`);
}

export async function verify() {
  const release = activeRelease();
  const names = readNames();
  sourceTree();
  checkTree();
  const pristine = join(work, 'pristine');
  const report = await importRelease({ release, names, out: pristine });
  const problems = verifyTree({ release, names, tree: pristine });
  if (problems.length) throw new Failure(`the import of ${names.release} is NOT the vendor's:\n${problems.join('\n')}`);
  log(
    `${names.release}: ${report.units} code files (${report.named} of ${report.classes} classes named) and ${report.bundles} asset bundles compile back to the vendor's`,
  );

  const filesOf = (tree) => new Set(PARTS.flatMap((part) => walk(join(tree, part)).map((file) => join(part, file))));
  const [ours, theirs] = [filesOf(src), filesOf(pristine)];
  const text = (tree, file) => readFileSync(join(tree, file), 'utf8');
  const differ = [...ours].filter(
    (file) => theirs.has(file) && !readFileSync(join(src, file)).equals(readFileSync(join(pristine, file))),
  );
  const renamed = new Set(
    differ.filter((file) => file.endsWith('.js') && canonical(text(src, file)) === canonical(text(pristine, file))),
  );
  const lists = {
    '~': differ.filter((file) => !renamed.has(file)),
    '+': [...ours].filter((file) => !theirs.has(file)),
    '-': [...theirs].filter((file) => !ours.has(file)),
  };
  log(
    `src/ against it: ${lists['~'].length} changed, ${renamed.size} only with other local names (the same program), ${lists['+'].length} added, ${lists['-'].length} removed`,
  );
  for (const [mark, files] of Object.entries(lists)) for (const file of files.sort()) log(`  ${mark} ${file}`);
}

export function patches() {
  const marks = patchMarks(sourceTree());
  for (const [id, files] of [...marks].sort()) log(`${id}\n  ${[...new Set(files)].sort().join('\n  ')}`);
  log(`${marks.size} patches`);
}

// A local comes out the way `locals --take` reads it.
const asEntry = ({ name, ...rest }) => (rest.function ? { ...rest, old: name } : { ...rest, name });

export function unnamed(_, flags) {
  const found = findUnnamed({ tree: sourceTree(), release: activeRelease(), names: readNames() });
  if (flags.json) log(JSON.stringify(found.map(asEntry), null, 1));
  else {
    for (const { kind, file, line, name, function: fn } of found)
      log(`${file}${line ? `:${line}` : ''} ${kind} ${name}${fn ? ` in ${fn}` : ''}`);
    log(`${found.length} without a name`);
  }
  if (found.length) process.exitCode = 1;
}

export async function names([file]) {
  const report = await applyProposal({
    tree: sourceTree(),
    names: readNames(),
    proposal: readJson(file),
    release: activeRelease(),
  });
  saveNames(report.names);
  log(
    `${report.classes} classes and ${report.members} members named; ${report.moved} files moved, ${report.files} files changed`,
  );
  for (const line of report.skipped) log(`skipped ${line}`);
}

// The source files a list of paths names: a file, or everything in a folder.
function filesAt(paths) {
  const code = join(sourceTree(), 'code');
  const files = paths
    .map((path) => path.replace(/^\/+|\/+$/g, ''))
    .flatMap((path) => {
      if (!existsSync(join(code, path))) throw new Failure(`${join(code, path)} is missing`);
      return statSync(join(code, path)).isDirectory() ? walk(join(code, path)).map((file) => join(path, file)) : [path];
    });
  return [...new Set(files.filter((file) => file.endsWith('.js')))].sort();
}

export async function locals(paths, flags) {
  if (!flags.take === !paths.length) throw new UsageError('locals takes paths, or --take');
  const code = join(sourceTree(), 'code');
  const known = readNames();
  known.locals ??= {};
  let report;
  if (flags.take) {
    report = await nameAsProposed({ code, proposal: readJson(flags.take), locals: known.locals });
    log(`${report.taken} locals named, ${report.already} had that name, ${report.refused.length} refused`);
    if (report.refused.length) process.exitCode = 2;
  } else {
    const as3 = flags.as3 ? { lookup: as3Index(resolve(flags.as3)), typeName } : null;
    report = await nameByRules({ code, files: filesAt(paths), locals: known.locals, as3 });
    const rules = Object.entries(report.named).map(([rule, count]) => `${count} by ${rule}`);
    log(
      `locals named: ${rules.join(', ') || 'none'}; ${report.refused.length} refused, ${report.stale} kept names without a local`,
    );
  }
  for (const { file, function: fn, line, old, new: to, reason } of report.refused)
    log(`refused ${file} ${fn ?? line ?? ''} ${old} -> ${to}: ${reason}`);
  saveNames(known);
}

export async function importTree([release], flags) {
  if (!flags.out) throw new UsageError('import needs --out');
  const given = flags.names ? readJson(flags.names) : readNames();
  const report = await importRelease({ release: vendor(release), names: given, out: resolve(flags.out) });
  log(
    `${report.units} code files (${report.named} of ${report.classes} classes named) and ${report.bundles} asset bundles in ${resolve(flags.out)}`,
  );
}

function protocolOf(release, via = []) {
  const id = releaseIdOf(release);
  const active = activeRelease();
  const known =
    release === active
      ? readNames()
      : carryNames({ names: readNames(), oldRelease: active, releases: [...via, release] });
  const { protocol: result, unnamed: left } = releaseProtocol({
    script: scriptOf(release),
    releaseId: id,
    names: known,
  });
  const counts = `${Object.keys(result.events).length} events, ${Object.keys(result.composers).length} composers`;
  return { result, summary: `${id}: ${counts}${left.length ? `, without a name here: ${left.join(', ')}` : ''}` };
}

export function protocol([release], flags) {
  const dir = vendor(release);
  const { result, summary } = protocolOf(dir, splitList(flags.via).map(vendor));
  const file = join(sourceTree(), 'protocols', `${majorOf(releaseIdOf(dir))}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeJson(file, result);
  log(`${summary}, in ${file}`);
}

// One file per release number. Of two builds with one number it is the one a hotel runs, else the one fetched last.
export async function protocols([given]) {
  const dir = resolve(given ?? join(here, '..', 'gamedata', 'protocols'));
  activeRelease();
  const live = Object.values(await liveReleases(undefined, warn));
  const have = listReleases(vendorRoot);
  for (const id of live) if (!have.includes(id)) warn(`a hotel runs ${id}, which is not in ${vendorRoot}`);
  const wanted = new Map([...have, ...live.filter((id) => have.includes(id))].map((id) => [majorOf(id), id]));
  mkdirSync(dir, { recursive: true });
  const failed = [];
  for (const [major, id] of wanted) {
    try {
      const { result, summary } = protocolOf(vendor(id));
      writeJson(join(dir, `${major}.json`), result);
      log(summary);
    } catch (error) {
      log(`${id}: ${error.message}`);
      failed.push(id);
    }
  }
  if (failed.length) throw new Failure(`no protocol for ${failed.join(', ')}`);
}
