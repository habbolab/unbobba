// The vendor's bundle to a source tree: one file per class or module, readable statements, source names.
import * as acorn from 'acorn';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import * as prettier from 'prettier';
import { visitNodes } from './ast.mjs';
import { formatIds, messageFile, splitNumbers } from './messages.mjs';
import { allocator, ID_HASH, takenNames } from './names.mjs';
import { PRETTIER, renderProgram } from './render.mjs';
import { findHelpers, parseBundle, splitUnits } from './units.mjs';

export const ORDER = 'order.txt';
const LICENSES = 'licenses.txt';
const PROGRAM = /^var ([\w$]+)=`((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)`;?\s*$/;
const EMBEDDED = /\bregisterProcessor\(/;
const programPath = (path) => path.replace(/\.js$/, '.worklet.js');

export function readBundle(source) {
  const ast = parseBundle(source);
  const helpers = findHelpers(source, ast.body);
  const units = splitUnits(source, ast.body, helpers);
  const end = ast.body.at(-1).end;
  const tail = source.slice(end).trim();
  return { ast, helpers, units, tail };
}

const STOP = new Set(['default']);

function registeredNames(ast, helpers, declared) {
  const registered = new Map();
  const note = (binding, name) => declared.has(binding) && !registered.has(binding) && registered.set(binding, name);
  const classOwn = (node) => {
    for (const member of node.body.body) {
      const call = member.type === 'StaticBlock' ? member.body[0]?.expression : null;
      if (
        call?.type === 'CallExpression' &&
        call.callee.name === helpers.name &&
        call.arguments[0]?.type === 'ThisExpression'
      )
        return call.arguments[1]?.value;
    }
    return null;
  };
  visitNodes(ast, (node) => {
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === helpers.name &&
      node.arguments[0]?.type === 'Identifier' &&
      typeof node.arguments[1]?.value === 'string'
    )
      note(node.arguments[0].name, node.arguments[1].value);
    const target =
      node.type === 'VariableDeclarator'
        ? [node.id, node.init]
        : node.type === 'AssignmentExpression'
          ? [node.left, node.right]
          : null;
    if (target?.[0].type !== 'Identifier' || target[1]?.type !== 'ClassExpression') return;
    const own = classOwn(target[1]);
    if (own) note(target[0].name, own);
  });
  return registered;
}

function nameStrings(ast) {
  const found = new Set();
  visitNodes(ast, (node) => {
    const named =
      node.type === 'CallExpression' && node.arguments.length === 2 && node.callee.type === 'Identifier'
        ? node.arguments[1]
        : node.type === 'BinaryExpression' && node.operator === 'in'
          ? node.left
          : null;
    if (typeof named?.value === 'string') found.add(named.value);
  });
  return found;
}

export function sourceIds(bundle, names, bindings) {
  const declared = bundle.units.flatMap((u) => u.declared);
  const registered = registeredNames(bundle.ast, bundle.helpers, new Set(declared));
  const fresh = allocator(new Set([...nameStrings(bundle.ast), ...Object.values(names.members ?? {})]));
  const ids = new Map();
  for (const b of declared) {
    const own = registered.get(b);
    const named = names.classes?.[b]?.name ?? names.bindings?.[b];
    if (own && ID_HASH.test(own) && named && !ids.has(own)) ids.set(own, fresh(bindings.get(b)));
  }
  for (const [id, name] of Object.entries(names.ids ?? {})) if (!ids.has(id)) ids.set(id, fresh(name));
  return ids;
}

export function renameMaps(source, bundle, names, taken = takenNames(source, bundle.ast)) {
  const members = new Map(Object.entries(names.members ?? {}));
  const ids = new Map(Object.entries(names.ids ?? {}));
  const seen = new Set();
  for (const [hash, name] of [...members, ...ids]) {
    if ((!ids.has(hash) && taken.members.has(name)) || seen.has(name))
      throw new Error(`names: ${hash} -> ${name} is a name already in use`);
    seen.add(name);
  }
  const declared = bundle.units.flatMap((u) => u.declared);
  const explicit = (b) => names.classes?.[b]?.name ?? names.bindings?.[b];
  const bindings = new Map();
  const used = new Set();
  for (const b of declared) {
    const name = explicit(b);
    if (!name) continue;
    if ((name !== b && taken.variables.has(name)) || used.has(name))
      throw new Error(`names: ${b} -> ${name} is a name already in use`);
    used.add(name);
    bindings.set(b, name);
  }
  const fresh = allocator(new Set([...taken.variables, ...used]));
  const registered = registeredNames(bundle.ast, bundle.helpers, new Set(declared));
  const fixed = { [bundle.helpers.name]: '__name', [bundle.helpers.esm]: '__esm', [bundle.helpers.cjs]: '__commonJS' };
  for (const b of declared) {
    if (bindings.has(b)) continue;
    const own = registered.get(b);
    const plain = own && !ID_HASH.test(own) ? own.replace(/^_+/, '') : null;
    bindings.set(
      b,
      fresh(
        fixed[b] ??
          (own && ID_HASH.test(own)
            ? own
            : plain && !STOP.has(plain) && /^[A-Za-z_$][\w$]*$/.test(plain)
              ? plain
              : `__${b}`),
      ),
    );
  }
  return { bindings, members, ids, taken };
}

function unitName(unit, last, helpers, names, bindings) {
  const first = unit.declared[0];
  if (unit.kind === 'class') {
    const entry = names.classes?.[unit.binding];
    const dir = entry?.dir ?? (ID_HASH.test(unit.own ?? '') || unit.inGame ? 'unsorted' : 'lib');
    return `${dir}/${bindings.get(unit.binding)}`;
  }
  if (unit.declared.includes(helpers.name)) return 'lib/runtime';
  if (!first) return last ? 'start' : `${unit.game ? 'unsorted' : 'lib'}/statements`;
  const lead = unit.declared.find((b) => names.classes?.[b]?.dir);
  if (lead) return `${names.classes[lead].dir}/${bindings.get(lead)}`;
  const shown = unit.declared.map((b) => bindings.get(b));
  const init = unit.kind === 'module' ? shown.find((n) => /^init[A-Z]/.test(n))?.slice(4) : null;
  const module =
    init && (shown.find((n) => n.toLowerCase() === init.toLowerCase()) ?? shown.find((n) => n.endsWith(init)) ?? init);
  const named = module ?? shown.find((n) => !n.startsWith('__')) ?? bindings.get(first).replace(/^__/, '');
  return `${unit.game ? 'unsorted' : 'lib'}/${named}`;
}

export function unitPaths(bundle, names, bindings) {
  const seen = new Map();
  return bundle.units.map((unit, index) => {
    const base = unitName(unit, index === bundle.units.length - 1, bundle.helpers, names, bindings).replace(
      /[^\w$./-]/g,
      '_',
    );
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return `${base}${count > 1 ? `-${count}` : ''}.js`;
  });
}

function render(units, maps) {
  const workers = Math.max(1, Math.min(availableParallelism() - 1, 10));
  const results = new Array(units.length);
  const batches = Array.from({ length: workers }, () => []);
  [...units.keys()]
    .sort((a, b) => units[b].length - units[a].length)
    .forEach((index, i) => batches[i % workers].push({ index, text: units[index] }));
  return Promise.all(
    batches
      .filter((b) => b.length)
      .map(
        (batch) =>
          new Promise((resolve, reject) => {
            const worker = new Worker(new URL('render-worker.mjs', import.meta.url), {
              workerData: { units: batch, maps },
            });
            let left = batch.length;
            worker.on('message', (message) => {
              if (message.error) return reject(new Error(`unit ${message.index}: ${message.error}`));
              results[message.index] = message;
              if (--left === 0) resolve();
            });
            worker.on('error', reject);
          }),
      ),
  ).then(() => results);
}

export function privateNames(text, map) {
  if (!map || !Object.keys(map).length) return text;
  const edits = [];
  for (const token of acorn.tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module' })) {
    if (token.type.label === 'privateId' && map[token.value])
      edits.push([token.start, token.end, `#${map[token.value]}`]);
  }
  let out = text;
  for (const [start, end, name] of edits.reverse()) out = out.slice(0, start) + name + out.slice(end);
  return out;
}

export async function importBundle({ source, names, out, paths: given }) {
  const bundle = readBundle(source);
  const maps = renameMaps(source, bundle, names);
  const paths = given ?? unitPaths(bundle, names, maps.bindings);
  const texts = bundle.units.map((unit) =>
    privateNames(
      unit.statements.map(([start, end]) => source.slice(start, end)).join('\n'),
      names.privates?.[unit.binding],
    ),
  );
  const rendered = await render(texts, { bindings: maps.bindings, members: maps.members, ids: maps.ids });
  const code = join(out, 'code');
  rmSync(code, { recursive: true, force: true });
  for (const [index, path] of paths.entries()) {
    const file = join(code, path);
    mkdirSync(dirname(file), { recursive: true });
    const program = PROGRAM.exec(texts[index]);
    if (program && EMBEDDED.test(program[2])) {
      const text = acorn.parseExpressionAt(`\`${program[2]}\``, 0, { ecmaVersion: 'latest' }).quasis[0].value.cooked;
      writeFileSync(join(code, programPath(path)), await renderProgram(text, { members: maps.members, ids: maps.ids }));
      writeFileSync(
        file,
        `var ${maps.bindings.get(program[1])} = __OC_PROGRAM__(${JSON.stringify(programPath(path))});\n`,
      );
      continue;
    }
    const numbers = splitNumbers(rendered[index].code);
    writeFileSync(file, numbers ? await prettier.format(numbers.text, PRETTIER) : rendered[index].code);
    if (numbers) writeFileSync(join(code, messageFile(path)), formatIds(numbers.ids));
  }
  writeFileSync(join(code, ORDER), paths.join('\n') + '\n');
  writeFileSync(join(code, LICENSES), bundle.tail.replace(/^\/\*!?\s*/, '').replace(/\s*\*\/$/, '') + '\n');
  const kept = rendered.filter((r) => r.kept !== 0);
  return {
    units: paths.length,
    classes: bundle.units.filter((u) => u.kind === 'class').length,
    named: bundle.units.filter((u) => u.kind === 'class' && names.classes?.[u.binding]).length,
    membersKept: kept.filter((r) => r.kept > 0).reduce((n, r) => n + r.kept, 0),
    unitsKept: kept.filter((r) => r.kept < 0).map((r) => paths[rendered.indexOf(r)]),
  };
}
