// The local variables of a source file, and renames of them that Babel's scopes show to be safe.
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import * as prettier from 'prettier';
import { PRETTIER } from './render.mjs';
import { canonical } from './verify.mjs';

const traverse = _traverse.default ?? _traverse;
export const IDENT = /^[A-Za-z_$][\w$]*$/;
export const RESERVED = new Set(('break case catch class const continue debugger default delete do else export extends false finally for function if import in '
  + 'instanceof new null return super switch this throw true try typeof var void while with yield let static await enum implements interface '
  + 'package private protected public arguments eval undefined NaN Infinity async of get set constructor').split(' '));
const MOST_ALIKE = 9;
const KINDS = new Set(['param', 'let', 'const', 'var', 'hoisted']);
const KEYED = /^(Object(Property|Method)|Class(Method|PrivateMethod|Property|PrivateProperty|AccessorProperty))$/;
const NOT_VARIABLES = /^(LabeledStatement|BreakStatement|ContinueStatement|MetaProperty|PrivateName)$/;

export const isFn = (p) => p.isFunction() || p.isStaticBlock();
const fnOf = (path) => (isFn(path) ? path : path.findParent(isFn));
export const keyName = (k, computed) => (computed ? null : k.type === 'Identifier' ? k.name : k.type === 'StringLiteral' ? k.value
  : k.type === 'PrivateName' ? `#${k.id.name}` : k.type === 'NumericLiteral' ? String(k.value) : null);

export function className(classPath) {
  const { node, parent } = classPath;
  if (node.id) return node.id.name;
  if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  return 'class';
}

export function segment(path) {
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

function isVariable(node, parent) {
  if (NOT_VARIABLES.test(parent.type)) return false;
  if (parent.computed) return true;
  if (parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') return parent.property !== node;
  return !(KEYED.test(parent.type) && parent.key === node);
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
      if (!isVariable(node, parent)) return;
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

// Which renames can be made without capturing or shadowing anything. They are made together, so names can trade
// places; one that clashes is left out, or gets a number after it when `suffix` allows.
export function plan(analysis, wanted, { suffix = false } = {}) {
  const accepted = new Map();
  const current = (binding) => accepted.get(binding) ?? binding.identifier.name;
  const globals = new Set(analysis.globals.map((g) => g.name));
  const isVisible = (binding, name) => (analysis.occurrences.get(binding) ?? []).some((o) => {
    for (let s = o.scope; s; s = s.parent) {
      if (Object.values(s.bindings).some((other) => other !== binding && current(other) === name)) return true;
      if (s === binding.scope) return false;
    }
    return false;
  });
  const captures = (binding, name) => {
    for (const [other, list] of analysis.occurrences) {
      if (other === binding || current(other) !== name) continue;
      for (const o of list) for (let s = o.scope; s && s !== other.scope; s = s.parent) if (s === binding.scope) return true;
    }
    return false;
  };
  const problem = (binding, name) => {
    if (analysis.unsafe) return 'the file uses eval or with';
    if (!analysis.byBinding.has(binding)) return 'not a local binding';
    if (!IDENT.test(name)) return 'not a valid identifier';
    if (RESERVED.has(name)) return 'a reserved word';
    if (globals.has(name)) return `${name} is a global used in this file`;
    if (isVisible(binding, name)) return `clashes with ${name} in scope`;
    if (captures(binding, name)) return `would capture the outer ${name}`;
    return null;
  };
  for (const [binding, name] of wanted) if (binding.identifier.name !== name) accepted.set(binding, name);
  const refused = [];
  for (let settled = false; !settled;) {
    settled = true;
    for (const [binding, name] of [...accepted].reverse()) {
      if (!problem(binding, name)) continue;
      accepted.delete(binding);
      refused.unshift([binding, name]);
      settled = false;
    }
  }
  const rejected = [];
  for (const [binding, name] of refused) {
    const names = suffix && !/^[ijk]$/.test(name) ? [name, ...Array.from({ length: MOST_ALIKE - 1 }, (_, i) => `${name}${i + 2}`)] : [name];
    const free = names.find((n) => !problem(binding, n));
    if (free) accepted.set(binding, free);
    else rejected.push({ binding, name, reason: problem(binding, name) });
  }
  return { accepted, rejected };
}

function edit(analysis, accepted) {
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
// The text with the renames made, formatted; as it was when the result is not provably the same program.
export async function renameFile(analysis, accepted) {
  if (!accepted.size) return { text: analysis.text, ok: true };
  const text = edit(analysis, accepted);
  if (canonical(analysis.text) !== canonical(text)) return { text: analysis.text, ok: false };
  return { text: await prettier.format(text, PRETTIER), ok: true };
}
