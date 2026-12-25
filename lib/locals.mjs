// The names of local variables: kept by file, enclosing function, position in it and the vendor's name, put on and
// taken off a source file, and carried to a new release by lining up the code around every use.
import { alignTokens, tokenize } from './align.mjs';
import { analyze, plan, renameFile } from './scope.mjs';

const LEAST_AGREEMENT = 0.5;
const PATCH = /^\s*\/\/ (end )?patch \S+$/;

const entryKey = (local) => `${local.ordinal}:${local.name}`;

// A function's key in the vendor's names, also when the local it is kept in has been named by us: the key of the
// inner function of `let pe = function () {}` stays .../pe after pe is named toBytes.
function vendorKey(fnKey, entries) {
  const out = [];
  for (const part of fnKey.split('/')) {
    const [, name, rest] = part.match(/^(.*?)(~\d+)?$/);
    const parent = entries?.[out.join('/')];
    const keys = parent ? Object.keys(parent) : [];
    const from = keys.some((key) => key.split(':')[1] === name)
      ? null
      : keys.find((key) => parent[key] === name)?.split(':')[1];
    out.push(`${from ?? name}${rest ?? ''}`);
  }
  return out.join('/');
}

export function record(store, file, analysis, accepted) {
  for (const [binding, name] of accepted) {
    const local = analysis.byBinding.get(binding);
    const fns = (store[file] ??= {});
    const entries = (fns[vendorKey(local.fnKey, fns)] ??= {});
    const earlier = Object.keys(entries).find(
      (key) => key.startsWith(`${local.ordinal}:`) && entries[key] === local.name,
    );
    entries[earlier ?? entryKey(local)] = name;
  }
}

function stored(analysis, entries, direction) {
  const wanted = new Map();
  const stale = [];
  const index = new Map(analysis.locals.map((l) => [`${vendorKey(l.fnKey, entries)}\n${l.ordinal}`, l]));
  for (const [fnKey, map] of Object.entries(entries ?? {})) {
    for (const [key, to] of Object.entries(map)) {
      const [ordinal, from] = key.split(':');
      const local = index.get(`${fnKey}\n${ordinal}`);
      const [have, want] = direction === 'name' ? [from, to] : [to, from];
      if (local && local.name === want) continue;
      if (!local || local.name !== have) {
        stale.push({ fnKey, key, to });
        continue;
      }
      wanted.set(local.binding, want);
    }
  }
  return { wanted, stale };
}

export async function applyStored(text, entries, direction = 'name') {
  const analysis = analyze(text);
  const { wanted, stale } = stored(analysis, entries, direction);
  const { accepted, rejected } = plan(analysis, wanted);
  const result = await renameFile(analysis, accepted);
  return { ...result, renamed: result.ok ? accepted.size : 0, stale, rejected };
}

// The lines of a file inside `// patch` marks: ours, so the vendor's names are not in them.
function patchedLines(text) {
  const lines = new Set();
  let open = false;
  text.split('\n').forEach((line, i) => {
    const mark = line.match(PATCH);
    if (open || mark) lines.add(i + 1);
    if (mark) open = !mark[1];
  });
  return lines;
}

// The locals of a file that still go by the name the vendor's minifier gave them.
export function unnamedLocals(analysis, entries = {}) {
  const patched = patchedLines(analysis.text);
  return analysis.locals.filter((local) => {
    const known = entries[vendorKey(local.fnKey, entries)] ?? {};
    const named = Object.entries(known).some(
      ([key, name]) => key.startsWith(`${local.ordinal}:`) && name === local.name,
    );
    return !named && !patched.has(local.binding.identifier.loc.start.line);
  });
}

const owners = (analysis) => {
  const at = new Map();
  for (const { binding } of analysis.locals)
    for (const { start } of analysis.occurrences.get(binding)) at.set(start, binding);
  return at;
};

// For every local of `to`, the local of `from` that stands in the same place in the code: most of its uses have to
// line up with that one, each next to a token that lines up too.
function counterparts(from, to) {
  const [a, b] = [tokenize(from.text), tokenize(to.text)];
  const [before, after] = [owners(from), owners(to)];
  const pairs = alignTokens(a, b);
  const votes = new Map();
  pairs.forEach(([i, j], n) => {
    const [x, y] = [before.get(a[i].start), after.get(b[j].start)];
    if (!x || !y) return;
    const beside = [pairs[n - 1], pairs[n + 1]].some(
      (pair) => pair && Math.abs(pair[0] - i) === 1 && Math.abs(pair[1] - j) === 1,
    );
    if (!beside) return;
    const tally = votes.get(y) ?? votes.set(y, new Map()).get(y);
    tally.set(x, (tally.get(x) ?? 0) + 1);
  });
  const ranked = [...votes]
    .map(([y, tally]) => [y, ...[...tally].sort((p, q) => q[1] - p[1])[0]])
    .sort((p, q) => q[2] - p[2]);
  const found = new Map();
  const taken = new Set();
  for (const [y, x, count] of ranked) {
    if (taken.has(x) || count < LEAST_AGREEMENT * to.occurrences.get(y).length) continue;
    taken.add(x);
    found.set(y, x);
  }
  return found;
}

// The new release's text with its locals called what the old release called them, so that a merge sees no change
// where only the minifier picked other letters.
export async function alignLocals(baseText, theirsText) {
  if (baseText === theirsText) return theirsText;
  const [base, theirs] = [analyze(baseText), analyze(theirsText)];
  const wanted = new Map([...counterparts(base, theirs)].map(([y, x]) => [y, x.identifier.name]));
  return (await renameFile(theirs, plan(theirs, wanted).accepted)).text;
}

const valueOf = (binding, text) => {
  const init = binding.path.isVariableDeclarator() ? binding.path.node.init : null;
  return init
    ? tokenize(text.slice(init.start, init.end))
        .map((t) => t.shape)
        .join(' ')
    : '';
};

// The entries of a file for its new text: each name goes with its variable, wherever that is now. The names whose
// variable is now given another value are listed, for they may no longer say what it holds.
export function carryLocals(before, after, entries) {
  if (before === after) return { entries, dropped: 0, doubtful: [] };
  const [from, to] = [analyze(before), analyze(after)];
  const nameOf = (local) => entries[local.fnKey]?.[entryKey(local)];
  const next = {};
  const kept = new Set();
  const doubtful = [];
  for (const [y, x] of counterparts(from, to)) {
    const name = nameOf(from.byBinding.get(x));
    if (!name) continue;
    const local = to.byBinding.get(y);
    (next[local.fnKey] ??= {})[entryKey(local)] = name;
    kept.add(x);
    if (valueOf(x, before) !== valueOf(y, after)) doubtful.push({ function: local.fnKey, name });
  }
  const dropped = from.locals.filter((local) => nameOf(local) && !kept.has(local.binding)).length;
  return { entries: next, dropped, doubtful };
}

// Resolves proposed names given by file, function or line and the old name to bindings; what can not be found is
// returned with the reason.
export function resolve(analysis, entries) {
  const wanted = new Map();
  const rejected = [];
  let already = 0;
  for (const entry of entries) {
    if (typeof entry.old !== 'string' || typeof entry.new !== 'string') {
      rejected.push({ entry, reason: 'needs old and new' });
      continue;
    }
    const there = (name) => {
      let found = analysis.locals.filter((l) => l.name === name);
      if (entry.function)
        found = found.filter(
          (l) =>
            l.fnKey === entry.function ||
            l.fnKey.endsWith(`.${entry.function}`) ||
            l.fnKey.endsWith(`/${entry.function}`),
        );
      if (entry.line != null) {
        const at = found.filter((l) => l.fn.node.loc.start.line <= entry.line && entry.line <= l.fn.node.loc.end.line);
        const inner = Math.min(...at.map((l) => l.fn.node.loc.end.line - l.fn.node.loc.start.line));
        found = at.filter((l) => l.fn.node.loc.end.line - l.fn.node.loc.start.line === inner);
        if (found.length > 1) {
          const exact = found.filter((l) => l.binding.identifier.loc?.start.line === entry.line);
          if (exact.length === 1) found = exact;
        }
      }
      return found;
    };
    const found = there(entry.old);
    if (!found.length && there(entry.new).length === 1) {
      already++;
      continue;
    }
    if (!found.length) rejected.push({ entry, reason: `no local ${entry.old} there` });
    else if (found.length > 1)
      rejected.push({
        entry,
        reason: `ambiguous: ${found.length} locals ${entry.old} (${found.map((l) => l.fnKey).join(', ')})`,
      });
    else if (wanted.has(found[0].binding)) rejected.push({ entry, reason: 'named twice in the proposal' });
    else (wanted.set(found[0].binding, entry.new), (found[0].entry = entry));
  }
  return { wanted, rejected, already };
}
