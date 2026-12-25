// Merges what a new vendor release changed into the source tree, three ways and file by file: the old release as
// imported (base), the tree (ours), the new release as imported with the names carried to it (theirs).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { walk } from './files.mjs';
import { ORDER } from './import.mjs';
import { alignLocals, applyStored, carryLocals } from './locals.mjs';
import { nameByRules } from './name-locals.mjs';

const MAX_MERGE_OUTPUT = 1 << 28;
const TEXT = /\.(js|txt|xml|json|html|webmanifest|css|md)$/;
const MARKED = /^<{7} /m;

function merge(ours, base, theirs) {
  const labels = ['-L', 'ours', '-L', 'old release', '-L', 'new release'];
  const result = spawnSync('git', ['merge-file', '-p', '--diff3', ...labels, ours, base, theirs], {
    encoding: 'utf8',
    maxBuffer: MAX_MERGE_OUTPUT,
  });
  if (result.status < 0 || result.status > 127 || result.error)
    throw new Error(`git merge-file failed on ${ours}: ${result.stderr}`);
  return { text: result.stdout, conflicts: result.status };
}

const PATCH_START = /^\s*\/\/ patch (\S+)$/;
const PATCH_MARK = /^\s*\/\/ patch ([\w.-]+)/gm;

// A conflict whose side here is the old release with whole patches before or after it is settled as the new release
// with the same patches around it.
export function settlePatchEdges(text) {
  let settled = 0;
  const hunk =
    /^<<<<<<< ours\n([\s\S]*?)^\|\|\|\|\|\|\| old release\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> new release\n/gm;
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

const read = (file) => readFileSync(file, 'utf8');

function mergeTexts(ours, base, theirs, files, report, label) {
  if (ours === base) {
    report.taken++;
    return theirs;
  }
  const paths = files.map((file) => `${file}.merge`);
  [ours, base, theirs].forEach((text, i) => writeFileSync(paths[i], text));
  const merged = merge(...paths);
  paths.forEach((path) => rmSync(path));
  const { text, settled } = merged.conflicts ? settlePatchEdges(merged.text) : { text: merged.text, settled: 0 };
  const left = merged.conflicts - settled;
  if (left) report.conflicts.push(`${label}: ${left} conflict(s) marked in the file`);
  else report.merged++;
  return text;
}

// A source file is merged in the vendor's names for its locals, all three texts with the letters the tree has, so
// that only what the release really changed is left. The names then go back on, each with its variable.
async function mergeSource([ours, base, theirs], locals, file, report) {
  const entries = locals[file] ?? {};
  const plain = await applyStored(read(ours), entries, 'vendor');
  if (!plain.ok || plain.rejected.length) {
    report.conflicts.push(
      `code/${file}: not merged, for its local names do not come off; see .data/update/theirs/code/${file}`,
    );
    return;
  }
  const [from, to] = await Promise.all([base, theirs].map((path) => alignLocals(plain.text, read(path))));
  if (from === to) return;
  const text = mergeTexts(plain.text, from, to, [ours, base, theirs], report, `code/${file}`);
  const conflicted = MARKED.test(text);
  const carried = carryLocals(plain.text, conflicted ? to : text, entries);
  report.dropped += carried.dropped;
  for (const { function: fn, name } of carried.doubtful)
    report.notes.push(`code/${file}: ${name} in ${fn} has another value now; see whether its name still fits`);
  locals[file] = carried.entries;
  if (conflicted) {
    writeFileSync(ours, text);
    report.notes.push(
      `code/${file}: settle the conflict, then put its local names back: node unbobba.mjs locals ${file}`,
    );
    return;
  }
  report.sources.push(file);
  const named = await applyStored(text, carried.entries);
  if (!named.ok) report.conflicts.push(`code/${file}: merged, but its local names do not go back on`);
  writeFileSync(ours, named.text);
}

async function mergeFile(files, locals, report, label) {
  const [ours, base, theirs] = files;
  const [hasOurs, hasBase, hasTheirs] = files.map((file) => existsSync(file));
  const file = label.startsWith('code/') && label.endsWith('.js') ? label.slice('code/'.length) : null;
  if (!hasTheirs) {
    if (!hasOurs || !hasBase) return;
    const plain = file ? (await applyStored(read(ours), locals[file], 'vendor')).text : null;
    if (same(ours, base) || (file && plain === (await alignLocals(plain, read(base))))) {
      rmSync(ours);
      delete locals[file];
    } else report.conflicts.push(`${label}: removed by the new release, changed here (left in place)`);
  } else if (!hasOurs) {
    if (hasBase) return void report.notes.push(`${label}: removed here, still in the new release (left out)`);
    mkdirSync(dirname(ours), { recursive: true });
    cpSync(theirs, ours);
    report.added.push(label);
    if (file) report.sources.push(file);
  } else if (same(theirs, ours) || (hasBase && same(theirs, base))) {
    return;
  } else if (file && hasBase) {
    await mergeSource(files, locals, file, report);
  } else if (hasBase && same(ours, base)) {
    cpSync(theirs, ours);
    report.taken++;
  } else if (!hasBase || !TEXT.test(ours)) {
    report.conflicts.push(`${label}: changed here and by the new release (left as it is here)`);
  } else {
    writeFileSync(ours, mergeTexts(read(ours), read(base), read(theirs), files, report, label));
  }
}

// How often every patch is marked in the source.
export function patchMarks(tree) {
  const files = new Map();
  for (const file of walk(join(tree, 'code')).filter((f) => f.endsWith('.js'))) {
    for (const [, id] of read(join(tree, 'code', file)).matchAll(PATCH_MARK))
      files.set(id, [...(files.get(id) ?? []), file]);
  }
  return files;
}

// Merges what changed from `base` to `theirs` into `tree`, and gives the locals' names for the result.
export async function mergeTrees({ tree, base, theirs, locals: given = {} }) {
  const locals = structuredClone(given);
  const marked = patchMarks(tree);
  const report = { taken: 0, merged: 0, added: [], sources: [], dropped: 0, conflicts: [], notes: [] };
  for (const part of ['code', 'assets', 'include']) {
    for (const file of new Set([...walk(join(base, part)), ...walk(join(theirs, part))])) {
      if (part === 'code' && file === ORDER) continue;
      const files = [tree, base, theirs].map((root) => join(root, part, file));
      await mergeFile(files, locals, report, `${part}/${file}`);
    }
  }
  await nameByRules({ code: join(tree, 'code'), files: report.sources, locals });
  const left = patchMarks(tree);
  for (const [id, files] of marked) {
    if (files.length !== (left.get(id)?.length ?? 0))
      report.conflicts.push(`patch ${id}: marked ${files.length} times before, ${left.get(id)?.length ?? 0} after`);
  }
  return {
    locals: Object.fromEntries(
      Object.entries(locals)
        .filter(([, fns]) => Object.keys(fns).length)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
    report,
  };
}

// The tree's order: the new release's, with our own files after the file they followed.
export function mergeOrder(tree, oldPaths, paths) {
  const file = join(tree, 'code', ORDER);
  const theirs = new Set(oldPaths);
  const order = [...paths];
  const position = new Map(order.map((path, i) => [path, i]));
  const own = [];
  let anchor = -1;
  for (const path of read(file).trim().split('\n')) {
    if (position.has(path)) anchor = position.get(path);
    else if (!theirs.has(path)) own.push([anchor, path]);
  }
  for (const [after, path] of own.reverse()) order.splice(after + 1, 0, path);
  writeFileSync(file, `${order.filter((path) => existsSync(join(tree, 'code', path))).join('\n')}\n`);
}
