// Names for the local variables of a source file: found from the code, checked against Babel's scopes, kept by a key
// that survives a new build (file, enclosing function, position of the binding in it, the vendor's name).
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import * as prettier from 'prettier';
import { PRETTIER } from './render.mjs';
import { canonical } from './verify.mjs';

const traverse = _traverse.default ?? _traverse;
export const SHORT = /^[A-Za-z_$][\w$]?$/;
const IDENT = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set(('break case catch class const continue debugger default delete do else export extends false finally for function if import in '
  + 'instanceof new null return super switch this throw true try typeof var void while with yield let static await enum implements interface '
  + 'package private protected public arguments eval undefined NaN Infinity async of get set constructor').split(' '));
const KINDS = new Set(['param', 'let', 'const', 'var', 'hoisted']);
const READS = /^(readInteger|readString|readBoolean|readShort|readByte|readFloat|readDouble|readLong|bytesAvailable)$/;
const DUMMY = '__li';

const isFn = (p) => p.isFunction() || p.isStaticBlock();
const fnOf = (path) => (isFn(path) ? path : path.findParent(isFn));
const keyName = (k, computed) => (computed ? null : k.type === 'Identifier' ? k.name : k.type === 'StringLiteral' ? k.value
  : k.type === 'PrivateName' ? `#${k.id.name}` : k.type === 'NumericLiteral' ? String(k.value) : null);

function className(classPath) {
  const { node, parent } = classPath;
  if (node.id) return node.id.name;
  if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  return 'class';
}

function segment(path) {
  const { node, parent } = path;
  const owner = () => {
    const cls = path.findParent((p) => p.isClass());
    return cls && path.parentPath.parentPath === cls ? `${className(cls)}.` : '';
  };
  if (path.isClassMethod() || path.isClassPrivateMethod() || path.isObjectMethod()) {
    const name = keyName(node.key, node.computed);
    if (name == null) return null;
    const kind = node.kind === 'get' || node.kind === 'set' ? `${node.kind} ` : '';
    return `${owner()}${node.static ? 'static ' : ''}${kind}${name}`;
  }
  if (path.isStaticBlock()) return `${owner()}static{}`;
  if ((parent.type === 'ClassProperty' || parent.type === 'ClassPrivateProperty') && parent.value === node) {
    const name = keyName(parent.key, parent.computed);
    const cls = path.findParent((p) => p.isClass());
    return name == null ? null : `${className(cls)}.${parent.static ? 'static ' : ''}${name}=`;
  }
  if (parent.type === 'ObjectProperty' && parent.value === node) return keyName(parent.key, parent.computed);
  if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier') return parent.id.name;
  if (node.type === 'FunctionDeclaration' && node.id) return node.id.name;
  if (parent.type === 'AssignmentExpression' && parent.right === node && parent.left.type === 'MemberExpression') {
    const name = keyName(parent.left.property, parent.left.computed);
    return name == null ? null : `${name}=`;
  }
  return null;
}

export function analyze(text) {
  const read = (sourceType) => {
    try {
      const ast = parse(text, { sourceType, allowReturnOutsideFunction: sourceType === 'script', errorRecovery: true });
      return ast.errors?.length ? { error: new Error(ast.errors[0].message) } : { ast };
    } catch (error) {
      return { error };
    }
  };
  let { ast, error } = read('script');
  if (error && /import\.meta|'import' and 'export'/.test(error.message)) ({ ast } = read('module'));
  if (!ast) throw error;
  const occurrences = new Map();
  const globals = [];
  const fnKeys = new Map();
  const used = new Map();
  let unsafe = false;
  const enterFn = (path) => {
    const parentFn = path.parentPath && fnOf(path.parentPath);
    const prefix = parentFn ? `${fnKeys.get(parentFn.node)}/` : '';
    let key = `${prefix}${segment(path) ?? '#'}`;
    if (key.endsWith('#')) {
      const n = used.get(key) ?? 0;
      used.set(key, n + 1);
      key = `${key}${n}`;
    } else if (used.has(key)) {
      const n = used.get(key) + 1;
      used.set(key, n);
      key = `${key}~${n}`;
    } else used.set(key, 1);
    fnKeys.set(path.node, key);
  };
  traverse(ast, {
    Function: enterFn,
    StaticBlock: enterFn,
    WithStatement() {
      unsafe = true;
    },
    Identifier(path) {
      const { node, parent } = path;
      if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.property === node && !parent.computed) return;
      if ((parent.type === 'ObjectProperty' || parent.type === 'ObjectMethod') && parent.key === node && !parent.computed) return;
      if (/^Class(Method|PrivateMethod|Property|PrivateProperty|AccessorProperty)$/.test(parent.type) && parent.key === node && !parent.computed) return;
      if (/^(LabeledStatement|BreakStatement|ContinueStatement)$/.test(parent.type)) return;
      if (parent.type === 'MetaProperty' || parent.type === 'PrivateName') return;
      const binding = path.scope.getBinding(node.name);
      if (!binding) {
        if (node.name === 'eval') unsafe = true;
        return void globals.push({ name: node.name, scope: path.scope });
      }
      const shorthand = (parent.type === 'ObjectProperty' && parent.shorthand && parent.value === node)
        || (parent.type === 'AssignmentPattern' && parent.left === node && path.parentPath.parent.type === 'ObjectProperty' && path.parentPath.parent.shorthand);
      if (!occurrences.has(binding)) occurrences.set(binding, []);
      occurrences.get(binding).push({ start: node.start, end: node.end, scope: path.scope, shorthand, name: node.name, path });
    },
  });
  const locals = [];
  const byFn = new Map();
  for (const binding of occurrences.keys()) {
    if (!KINDS.has(binding.kind)) continue;
    const fn = binding.kind === 'param' ? binding.scope.path : fnOf(binding.scope.path);
    if (!fn || !fnKeys.has(fn.node)) continue;
    if (!byFn.has(fn.node)) byFn.set(fn.node, { fn, list: [] });
    byFn.get(fn.node).list.push(binding);
  }
  for (const { fn, list } of byFn.values()) {
    list.sort((a, b) => a.identifier.start - b.identifier.start);
    list.forEach((binding, ordinal) => locals.push({ binding, fn, fnKey: fnKeys.get(fn.node), ordinal, name: binding.identifier.name }));
  }
  locals.sort((a, b) => a.binding.identifier.start - b.binding.identifier.start);
  return { text, ast, occurrences, globals, locals, unsafe, byBinding: new Map(locals.map((l) => [l.binding, l])) };
}

export function stats(analysis) {
  const all = analysis.locals.length;
  const short = analysis.locals.filter((l) => l.name.length <= 2).length;
  const dummies = analysis.locals.filter((l) => isDummy(l.binding)).length;
  return { all, short, dummies };
}

const isDummy = (binding) => binding.path.isVariableDeclarator() && binding.path.node.init?.type === 'Identifier' && binding.path.node.init.name === DUMMY
  && binding.referencePaths.length === 0;

// Which renames can be made without capturing or shadowing anything: each wanted name is tried as it is and with
// a number after it when `suffix` allows, in order; what fails is returned with the reason.
export function plan(analysis, wanted, { suffix = false } = {}) {
  const accepted = new Map();
  const rejected = [];
  const current = (b) => accepted.get(b) ?? b.identifier.name;
  const freeNames = new Set(analysis.globals.map((g) => g.name));
  const problem = (binding, name) => {
    if (!IDENT.test(name)) return 'not a valid identifier';
    if (RESERVED.has(name)) return 'a reserved word';
    if (freeNames.has(name)) return `${name} is a global used in this file`;
    for (const o of analysis.occurrences.get(binding) ?? []) {
      for (let s = o.scope; s; s = s.parent) {
        for (const other of Object.values(s.bindings)) if (other !== binding && current(other) === name) return `clashes with ${name} in scope`;
        if (s === binding.scope) break;
      }
    }
    for (const [other, list] of analysis.occurrences) {
      if (other === binding || current(other) !== name) continue;
      for (const o of list) {
        for (let s = o.scope; s; s = s.parent) {
          if (s === other.scope) break;
          if (Object.values(s.bindings).includes(binding)) return `would capture the outer ${name}`;
        }
      }
    }
    return null;
  };
  for (const [binding, name] of wanted) {
    if (analysis.unsafe) {
      rejected.push({ binding, name, reason: 'the file uses eval or with' });
      continue;
    }
    if (!analysis.byBinding.has(binding)) {
      rejected.push({ binding, name, reason: 'not a local binding' });
      continue;
    }
    if (current(binding) === name) continue;
    let reason = problem(binding, name);
    let chosen = reason ? null : name;
    for (let k = 2; reason && suffix && k <= 3 && !/^(i|j|k)$/.test(name); k++) {
      if (!problem(binding, `${name}${k}`)) chosen = `${name}${k}`, reason = null;
    }
    if (chosen) accepted.set(binding, chosen);
    else rejected.push({ binding, name, reason });
  }
  return { accepted, rejected };
}

export function edit(analysis, accepted) {
  const edits = [];
  for (const [binding, name] of accepted) {
    for (const o of analysis.occurrences.get(binding) ?? []) {
      const { parent } = o.path;
      if (parent.type === 'ObjectProperty' && parent.value === o.path.node && !parent.shorthand && !parent.computed && parent.key.type === 'Identifier'
        && parent.key.name === name && parent.key.end <= o.start) edits.push([parent.start, parent.end, name]);
      else edits.push([o.start, o.end, o.shorthand ? `${o.name}: ${name}` : name]);
    }
  }
  let text = analysis.text;
  for (const [start, end, replacement] of edits.sort((p, q) => q[0] - p[0])) text = text.slice(0, start) + replacement + text.slice(end);
  return text;
}

// Renames and proves the file is the same program after it; formats it when it was formatted before.
export async function renameFile(analysis, accepted) {
  if (!accepted.size) return { text: analysis.text, ok: true };
  const text = edit(analysis, accepted);
  let same = false;
  try {
    same = canonical(analysis.text) === canonical(text);
  } catch {
    same = false;
  }
  if (!same) return { text: analysis.text, ok: false };
  return { text: await formatted(analysis.text, text), ok: true };
}

export async function formatted(before, after) {
  try {
    if ((await prettier.format(before, PRETTIER)) !== before) return after;
    return await prettier.format(after, PRETTIER);
  } catch {
    return after;
  }
}

export const entryKey = (local) => `${local.ordinal}:${local.name}`;

// A function's key in the vendor's names, also when the local it is kept in has been named by us: the key of the
// inner function of `let pe = function () {}` stays .../pe after pe is named toBytes.
export function vendorKey(fnKey, entries) {
  const out = [];
  for (const part of fnKey.split('/')) {
    const [, name, rest] = part.match(/^(.*?)(~\d+)?$/);
    const parent = entries?.[out.join('/')];
    const keys = parent ? Object.keys(parent) : [];
    const from = keys.some((key) => key.split(':')[1] === name) ? null : keys.find((key) => parent[key] === name)?.split(':')[1];
    out.push(`${from ?? name}${rest ?? ''}`);
  }
  return out.join('/');
}

export function record(store, file, analysis, accepted) {
  for (const [binding, name] of accepted) {
    const local = analysis.byBinding.get(binding);
    const fns = (store[file] ??= {});
    const entries = (fns[vendorKey(local.fnKey, fns)] ??= {});
    const earlier = Object.keys(entries).find((key) => key.startsWith(`${local.ordinal}:`) && entries[key] === local.name);
    if (!earlier) entries[entryKey(local)] = name;
    else if (earlier === `${local.ordinal}:${name}`) delete entries[earlier];
    else entries[earlier] = name;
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

// Names that trade places (a to b while b becomes c) are taken through free names of their own first.
export async function applyStored(text, entries, direction = 'name') {
  const analysis = analyze(text);
  const { wanted, stale } = stored(analysis, entries, direction);
  const { accepted, rejected } = plan(analysis, wanted);
  if (rejected.length) {
    const temporary = new Map([...wanted.keys()].map((binding, n) => [binding, `$local${n}$`]));
    const first = await renameFile(analysis, plan(analysis, temporary).accepted);
    if (first.ok) {
      const between = analyze(first.text);
      const final = new Map(between.locals.flatMap((l) => {
        const n = l.name.match(/^\$local(\d+)\$$/)?.[1];
        return n == null ? [] : [[l.binding, [...wanted.values()][n]]];
      }));
      const second = plan(between, final);
      if (second.rejected.length < rejected.length) {
        const result = await renameFile(between, second.accepted);
        if (result.ok) return { text: result.text, ok: true, renamed: second.accepted.size, stale, rejected: second.rejected };
      }
    }
  }
  const result = await renameFile(analysis, accepted);
  return { text: result.text, ok: result.ok, renamed: result.ok ? accepted.size : 0, stale, rejected };
}

const strip = (name) => name.replace(/^[_$#]+/, '');
const lower = (name) => {
  if (/^[A-Z0-9]+$/.test(name)) return name.toLowerCase();
  const run = name.match(/^[A-Z]+(?=[A-Z][a-z])/)?.[0];
  return run ? run.toLowerCase() + name.slice(run.length) : name[0].toLowerCase() + name.slice(1);
};
const usable = (name) => name && IDENT.test(name) && name.length > 2 && !/[a-z](As|By|For|From|To|With|Of|In|At|On)$/.test(name) && !RESERVED.has(name) && !/^_r[0-9a-f]{14}$/.test(name);
const unwrap = (node) => {
  for (;;) {
    if (!node) return node;
    if (node.type === 'AwaitExpression' || node.type === 'ParenthesizedExpression') node = node.argument ?? node.expression;
    else if (node.type === 'LogicalExpression' && (node.operator === '??' || node.operator === '||')) node = node.left;
    else if (node.type === 'TSAsExpression') node = node.expression;
    else return node;
  }
};
const memberName = (node) => (node && (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') ? keyName(node.property, node.computed) : null);
const PREFIXED = /^(get|load|fetch|create|find|request)([A-Z][\w$]*)$/;
const NOT_A_TYPE = new Set(['Array', 'Object', 'Function', 'Promise', 'Number', 'String', 'Boolean', 'Symbol']);

const LOOKUP = /^(find|get)(Child|ListItem|Asset|Selectable|Node|Element|Parent|Widget)\w*By(Name|Tag)$/;
const WORDS = { txt: 'text', btn: 'button', but: 'button', cont: 'container', ctr: 'container', bg: 'background', img: 'image', bmp: 'bitmap',
  lbl: 'label', desc: 'description', msg: 'message', chk: 'checkbox' };

// The name of a window, list item or asset looked up by a string: findChildByName("ok_btn") gives okButton.
function fromLookup(node) {
  const callee = node.type === 'CallExpression' || node.type === 'OptionalCallExpression' ? memberName(node.callee) : null;
  const literal = node.arguments?.[0];
  if (!LOOKUP.test(callee ?? '') || literal?.type !== 'StringLiteral') return null;
  const words = literal.value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map((w) => w.toLowerCase()).map((w) => WORDS[w] ?? w).slice(-4);
  const name = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');
  return /^[a-z]/.test(name) ? name : null;
}

function fromInit(init) {
  const node = unwrap(init);
  if (!node) return null;
  const looked = fromLookup(node);
  if (looked) return looked;
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const name = memberName(node);
    return name ? strip(name) : null;
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = node.callee.type === 'Identifier' ? node.callee.name : memberName(node.callee);
    if (callee === 'indexOf' || callee === 'findIndex') return 'index';
    const match = callee?.match(PREFIXED);
    return match ? lower(match[2]) : null;
  }
  if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && /^[A-Z]/.test(node.callee.name) && !NOT_A_TYPE.has(node.callee.name)) {
    return lower(node.callee.name);
  }
  return null;
}

const paramIndex = (local) => (local.binding.kind === 'param' ? local.fn.node.params.findIndex((p) => p === local.binding.path.node
  || (p.type === 'AssignmentPattern' && p.left === local.binding.identifier) || p === local.binding.identifier) : -1);

function fieldOf(local) {
  const fields = new Set();
  for (const ref of local.binding.referencePaths) {
    const { parent } = ref;
    if (parent.type === 'AssignmentExpression' && parent.right === ref.node && ['=', '??='].includes(parent.operator)
      && parent.left.type === 'MemberExpression' && parent.left.object.type === 'ThisExpression') {
      const name = keyName(parent.left.property, parent.left.computed);
      if (name) fields.add(strip(name));
    }
  }
  return fields.size === 1 ? [...fields][0] : null;
}

function as3Param(local, lookup, file) {
  const index = paramIndex(local);
  if (index < 0 || !lookup) return null;
  const fn = local.fn;
  if (!(fn.isClassMethod() || fn.isClassPrivateMethod())) return null;
  const cls = fn.findParent((p) => p.isClass());
  const found = lookup(className(cls), file);
  const method = keyName(fn.node.key, fn.node.computed);
  if (!found || !method) return null;
  const kind = fn.node.kind === 'get' || fn.node.kind === 'set' ? `${fn.node.kind} ` : '';
  const params = found.methods.get(`${fn.node.static ? 'static ' : ''}${kind}${method}`);
  if (!params || params.length !== fn.node.params.length) return null;
  const type = params[index];
  if (!type || params.filter((t) => t === type).length > 1) return null;
  return type;
}

function forCounter(local) {
  const decl = local.binding.path.parentPath;
  const loop = decl?.parentPath;
  if (!loop?.isForStatement() || loop.node.init !== decl.node || local.binding.constantViolations.some((v) => v.parentPath !== loop)) return false;
  const { test, update } = loop.node;
  const name = local.binding.identifier.name;
  return test?.type === 'BinaryExpression' && ['<', '<=', '>', '>='].includes(test.operator) && test.left.type === 'Identifier' && test.left.name === name
    && update && ((update.type === 'UpdateExpression' && update.argument.name === name) || (update.type === 'AssignmentExpression' && update.left.name === name));
}

function loopBound(local) {
  const init = unwrap(local.binding.path.node?.init);
  if (!init || init.type !== 'CallExpression' || !READS.test(memberName(init.callee) ?? '') || memberName(init.callee) !== 'readInteger') return false;
  return local.binding.referencePaths.length > 0 && local.binding.referencePaths.every((ref) => ref.parent.type === 'BinaryExpression' && ref.parent.right === ref.node
    && ref.parentPath.parentPath.isForStatement() && ref.parentPath.parentPath.node.test === ref.parent);
}

function usage(local) {
  const { binding, fn } = local;
  if (binding.path.isCatchClause?.() || binding.path.parentPath?.isCatchClause?.() || binding.path.parent?.type === 'CatchClause') return 'error';
  if (binding.kind !== 'param' || binding.identifier !== fn.node.params[paramIndex(local)] && fn.node.params[paramIndex(local)]?.left !== binding.identifier) return null;
  const refs = binding.referencePaths;
  if (refs.length && refs.some((r) => READS.test(memberName(r.parent) ?? '') && r.parent.object === r.node)
    && refs.every((r) => (memberName(r.parent) && r.parent.object === r.node && READS.test(memberName(r.parent)))
      || (r.parent.type === 'NewExpression' && r.parent.arguments.includes(r.node)))) return 'wrapper';
  const keys = new Set(refs.map((r) => (r.parent.type === 'ObjectProperty' && r.parent.value === r.node && !r.parent.shorthand ? keyName(r.parent.key, r.parent.computed) : null)));
  if (refs.length && keys.size === 1 && !keys.has(null)) return [...keys][0];
  const lists = new Set(refs.map((r) => {
    const list = r.parent.type === 'CallExpression' && r.parent.arguments.length === 1 && r.parent.arguments[0] === r.node ? r.parent.callee : null;
    if (!list || !/^(push|includes|indexOf)$/.test(memberName(list) ?? '') || list.object.type !== 'MemberExpression' || list.object.object.type !== 'ThisExpression') return null;
    return keyName(list.object.property, list.object.computed);
  }));
  if (refs.length && lists.size === 1 && !lists.has(null)) {
    const plural = strip([...lists][0]);
    if (/[^s]s$/.test(plural) && !/(ss|us|is)$/.test(plural)) return plural.slice(0, -1);
  }
  if (fn.node.params.length === 1) {
    const seg = segment(fn) ?? '';
    const own = seg.replace(/^.*\./, '').replace(/^(static |get |set )+/, '').replace(/=$/, '');
    if (/^(on|handle)[A-Z]/.test(own)) return 'event';
    if (fn.isArrowFunctionExpression() && fn.node.body.type === 'CallExpression') {
      const call = fn.node.body;
      const target = memberName(call.callee);
      if (call.callee.object?.type === 'ThisExpression' && /^(on|handle)[A-Z]/.test(target ?? '') && call.arguments.length === 1
        && call.arguments[0].type === 'Identifier' && call.arguments[0].name === binding.identifier.name) return 'event';
    }
  }
  if (fn.isClassMethod() && fn.node.kind === 'constructor' && refs.length === 1) {
    const call = refs[0].parent;
    const cls = fn.findParent((p) => p.isClass());
    const base = cls.node.superClass?.type === 'Identifier' ? cls.node.superClass.name : '';
    if (call.type === 'CallExpression' && call.callee.type === 'Super' && call.arguments[0] === refs[0].node && /MessageEvent$/.test(base)) return 'callback';
  }
  return null;
}

// A name only made from the method that gave the value (childByName2 for findChildByName("caption")), where the
// string looked up says more.
function generic(local) {
  const { binding } = local;
  if (!binding.path.isVariableDeclarator() || binding.constantViolations.length) return false;
  const node = unwrap(binding.path.node.init);
  if (!node || !fromLookup(node)) return false;
  const match = memberName(node.callee)?.match(PREFIXED);
  return !!match && local.name.replace(/\d+$/, '') === lower(match[2]);
}

// Deterministic names from the code: one rule per binding, the first that gives a name.
export function propose(analysis, { file, as3 } = {}) {
  const wanted = new Map();
  const rules = new Map();
  const as3Typed = { methods: 0, matched: 0 };
  const seen = new Set();
  const { typeName } = as3;
  for (const local of analysis.locals) {
    const fn = local.fn;
    if ((fn.isClassMethod() || fn.isClassPrivateMethod()) && fn.node.params.length && !seen.has(fn.node)) {
      seen.add(fn.node);
      as3Typed.methods++;
      const cls = fn.findParent((p) => p.isClass());
      const found = as3.lookup?.(className(cls), file);
      const method = keyName(fn.node.key, fn.node.computed);
      const kind = fn.node.kind === 'get' || fn.node.kind === 'set' ? `${fn.node.kind} ` : '';
      const params = found?.methods.get(`${fn.node.static ? 'static ' : ''}${kind}${method}`);
      if (params && params.length === fn.node.params.length) as3Typed.matched++;
    }
    if (!(SHORT.test(local.name) || generic(local)) || isDummy(local.binding)) continue;
    let name = null;
    let rule = null;
    const give = (r, n) => {
      if (!name && usable(n)) [name, rule] = [n, r];
    };
    if (local.binding.kind === 'param') {
      give('field', fieldOf(local));
      const type = as3Param(local, as3.lookup, file);
      if (type) give('as3', typeName(type));
    } else if (local.binding.constantViolations.length === 0 && local.binding.path.isVariableDeclarator()) {
      give('init', fromInit(local.binding.path.node.init));
    }
    if (!name && local.binding.path.isVariableDeclarator() && loopBound(local)) give('usage', 'count');
    if (!name && local.binding.path.isVariableDeclarator() && forCounter(local)) {
      let outer = 0;
      for (let p = local.binding.path.parentPath.parentPath.parentPath; p && !isFn(p); p = p.parentPath) if (p.isForStatement()) outer++;
      const n = ['i', 'j', 'k'][outer];
      if (n && n !== local.name) [name, rule] = [n, 'counter'];
    }
    if (!name) give('usage', usage(local));
    if (name) {
      wanted.set(local.binding, name);
      rules.set(local.binding, rule);
    }
  }
  return { wanted, rules, as3Typed };
}

// Resolves proposed names given by file, function or line and the old name to bindings; what can not be found is
// returned with the reason.
export function resolve(analysis, entries) {
  const wanted = new Map();
  const rejected = [];
  let already = 0;
  for (const entry of entries) {
    const there = (name) => {
      let found = analysis.locals.filter((l) => l.name === name);
      if (entry.function) found = found.filter((l) => l.fnKey === entry.function || l.fnKey.endsWith(`.${entry.function}`) || l.fnKey.endsWith(`/${entry.function}`));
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
    else if (found.length > 1) rejected.push({ entry, reason: `ambiguous: ${found.length} locals ${entry.old} (${found.map((l) => l.fnKey).join(', ')})` });
    else if (wanted.has(found[0].binding)) rejected.push({ entry, reason: 'named twice in the proposal' });
    else wanted.set(found[0].binding, entry.new), found[0].entry = entry;
  }
  return { wanted, rejected, already };
}

export function formatLocals(locals) {
  const files = Object.keys(locals).sort();
  return `{\n "locals": {\n${files.map((f) => `  ${JSON.stringify(f)}: ${JSON.stringify(locals[f])}`).join(',\n')}\n }\n}\n`;
}
