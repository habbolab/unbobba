// The names the source tree uses instead of the vendor's: one map per namespace, each a bijection, so the compiler can
// put the vendor's name back exactly.
//   bindings: top-level variable of the bundle  <->  source name      (import only; the minifier renames them anyway)
//   members:  hashed member name `_r…`          <->  source name      (import and compile)
//   ids:      class id string `_i…`             <->  source id        (import and compile; the same until an update)
// A source name is never a name the bundle or the browser already uses, so a rename can not capture anything.
import { readFileSync } from 'node:fs';
import * as acorn from 'acorn';
import _traverse from '@babel/traverse';
import { visitNodes } from './ast.mjs';

const traverse = _traverse.default ?? _traverse;
const here = new URL('.', import.meta.url);
export const RESERVED = (
  'break case catch class const continue debugger default delete do else export extends false finally for function if import in ' +
  'instanceof new null return super switch this throw true try typeof var void while with yield let static await enum implements interface ' +
  'package private protected public arguments eval undefined NaN Infinity async of get set'
).split(' ');
export const IDENT = /^[A-Za-z_$][\w$]*$/;
export const MEMBER_HASH = /^_r[0-9a-f]{14}$/;
export const ID_HASH = /^_i[0-9a-f]{14}$/;

const web = () => JSON.parse(readFileSync(new URL('web-names.json', here), 'utf8'));

const keyOf = (parent, node) => {
  if (!parent) return false;
  if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.property === node)
    return !parent.computed;
  if (
    [
      'Property',
      'MethodDefinition',
      'PropertyDefinition',
      'ObjectProperty',
      'ObjectMethod',
      'ClassMethod',
      'ClassProperty',
      'ClassAccessorProperty',
      'AccessorProperty',
    ].includes(parent.type) &&
    parent.key === node
  )
    return !parent.computed;
  return false;
};
const labelOf = (parent, node) =>
  parent &&
  ((['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.type) && parent.label === node) ||
    parent.type === 'MetaProperty' ||
    parent.type === 'ExportSpecifier' ||
    parent.type === 'ImportSpecifier');

const nameString = (parent, node) =>
  parent &&
  ((parent.type === 'CallExpression' &&
    parent.callee.type === 'Identifier' &&
    parent.arguments.length === 2 &&
    parent.arguments[1] === node) ||
    (parent.type === 'BinaryExpression' && parent.operator === 'in' && parent.left === node));

export function variablesIn(ast) {
  const variables = new Set();
  visitNodes(ast, (node, parents) => {
    const parent = parents.at(-1);
    if (node.type === 'Identifier' && !keyOf(parent, node) && !labelOf(parent, node)) variables.add(node.name);
  });
  return variables;
}

export function takenNames(source, ast) {
  const variables = variablesIn(ast);
  const { globals, members } = web();
  return {
    variables: new Set([...variables, ...globals, ...RESERVED]),
    members: new Set([...source.match(/[A-Za-z_$][\w$]*/g), ...members, ...globals, ...RESERVED]),
  };
}

export function allocator(taken) {
  const used = new Set();
  return (wanted) => {
    let name = IDENT.test(wanted) ? wanted : wanted.replace(/[^\w$]/g, '_').replace(/^(\d)/, '_$1');
    if (taken.has(name) || used.has(name)) name += '_';
    for (let k = 2; taken.has(name) || used.has(name); k++) name = `${name.replace(/_\d*$/, '')}_${k}`;
    used.add(name);
    return name;
  };
}

export function applyNames(ast, { bindings, members, ids = new Map() }) {
  let program = null;
  const names = new Set(bindings.values());
  traverse(ast, {
    Program(path) {
      program = path.scope;
    },
    Identifier(path) {
      const { node, parent } = path;
      if (keyOf(parent, node)) {
        const to = members.get(node.name);
        if (!to) return;
        if (parent.type === 'ObjectProperty' && parent.shorthand) parent.shorthand = false;
        node.name = to;
        return;
      }
      if (labelOf(parent, node) || parent.type === 'PrivateName') return;
      const to = bindings.get(node.name);
      if (!to) return;
      const binding = path.scope.getBinding(node.name);
      if (binding && binding.scope !== program) return;
      if (parent.type === 'ObjectProperty' && parent.shorthand && parent.value === node) parent.shorthand = false;
      node.name = to;
    },
    StringLiteral(path) {
      const to = members.get(path.node.value) ?? ids.get(path.node.value);
      if (to && nameString(path.parent, path.node)) path.node.value = to;
    },
  });
  traverse(ast, {
    ClassExpression(path) {
      const { node, parent } = path;
      const outer =
        parent.type === 'VariableDeclarator'
          ? parent.id
          : parent.type === 'AssignmentExpression' && parent.operator === '='
            ? parent.left
            : null;
      if (!node.id || outer?.type !== 'Identifier' || node.id.name === outer.name || !names.has(outer.name)) return;
      path.scope.rename(node.id.name, outer.name);
    },
  });
  return ast;
}

export function rewrite(code, { members, strings, variables }, file = 'source') {
  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
  const edits = [];
  const done = new Set();
  visitNodes(ast, (node, parents) => {
    const parent = parents.at(-1);
    if (node.type === 'Identifier') {
      if (done.has(node)) return;
      if (parent?.type === 'Property' && parent.shorthand && parent.key === node) {
        done.add(node).add(parent.value);
        if (parent.value?.type === 'AssignmentPattern') done.add(parent.value.left);
        const [key, value] = [members?.get(node.name), variables?.get(node.name)];
        if (key || value) edits.push([node.start, node.end, `${key ?? node.name}: ${value ?? node.name}`]);
        return;
      }
      const to = keyOf(parent, node)
        ? members?.get(node.name)
        : labelOf(parent, node)
          ? null
          : variables?.get(node.name);
      if (to) edits.push([node.start, node.end, to]);
    } else if (node.type === 'Literal' && typeof node.value === 'string' && strings && nameString(parent, node)) {
      const to = strings.get(node.value);
      if (to) edits.push([node.start, node.end, JSON.stringify(to)]);
    }
  });
  if (!edits.length) return code;
  edits.sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [start, end, text] of edits) {
    out += code.slice(at, start) + text;
    at = end;
  }
  return out + code.slice(at);
}
