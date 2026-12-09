// A few of the vendor's modules hide their strings in a table and look them up by number. This puts the strings
// back where they are used, so those modules read and compile like the rest.
import vm from 'node:vm';
import * as acorn from 'acorn';
import { findHelpers } from './units.mjs';

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const IDENT = /^[A-Za-z_$][\w$]*$/;

const each = (node, visit, parents = []) => {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  const next = [...parents, node];
  for (const key in node) {
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) each(child, visit, next);
    else if (value && typeof value.type === 'string') each(value, visit, next);
  }
};

function lookups(body) {
  const found = [];
  for (const statement of body) {
    if (statement.type !== 'FunctionDeclaration' || statement.params.length < 1) continue;
    const [first, second] = statement.body.body;
    const shift = first?.type === 'ExpressionStatement' ? first.expression : null;
    const table = second?.type === 'VariableDeclaration' ? second.declarations[0]?.init : null;
    if (shift?.type !== 'AssignmentExpression' || shift.right?.type !== 'BinaryExpression' || shift.right.operator !== '-') continue;
    if (table?.type !== 'CallExpression' || table.callee.type !== 'Identifier') continue;
    found.push({ name: statement.id.name, node: statement, table: table.callee.name });
  }
  return found;
}

function runnable(source, body, lookup, helper) {
  const table = body.find((s) => s.type === 'FunctionDeclaration' && s.id.name === lookup.table);
  const turn = body.find((s) => s.type === 'ExpressionStatement' && s.expression.type === 'CallExpression'
    && FUNCTIONS.has(s.expression.callee.type) && s.expression.arguments[0]?.name === lookup.table);
  if (!table || !turn) return null;
  const text = (node) => source.slice(node.start, node.end);
  return vm.runInNewContext(`var ${helper}=(f)=>f;${text(table)};${text(lookup.node)};${text(turn)};${lookup.name}`, {}, { timeout: 5000 });
}

function declared(fn) {
  const names = new Map();
  const pattern = (node, init) => {
    if (!node) return;
    if (node.type === 'Identifier') names.set(node.name, names.has(node.name) ? null : (init ?? null));
    else if (node.type === 'ObjectPattern') node.properties.forEach((p) => pattern(p.value ?? p.argument));
    else if (node.type === 'ArrayPattern') node.elements.forEach((e) => pattern(e));
    else if (node.type === 'AssignmentPattern') pattern(node.left);
    else if (node.type === 'RestElement') pattern(node.argument);
  };
  for (const param of fn.params ?? []) pattern(param);
  const inside = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node !== fn && FUNCTIONS.has(node.type)) {
      if (node.type === 'FunctionDeclaration') pattern(node.id);
      return;
    }
    if (node.type === 'VariableDeclarator') pattern(node.id, node.init?.type === 'Identifier' ? node.init.name : undefined);
    if (node.type === 'ClassDeclaration') pattern(node.id);
    if (node.type === 'CatchClause') pattern(node.param);
    for (const key in node) {
      const value = node[key];
      if (Array.isArray(value)) value.forEach(inside);
      else if (value && typeof value.type === 'string') inside(value);
    }
  };
  inside(fn.type === 'Program' ? fn : fn.body);
  if (fn.type === 'Program') for (const s of fn.body) if (s.type === 'FunctionDeclaration') pattern(s.id);
  return names;
}

export function decodeStrings(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const helper = findHelpers(source, ast.body).name;
  const decoders = new Map();
  for (const lookup of lookups(ast.body)) {
    const run = runnable(source, ast.body, lookup, helper);
    if (run) decoders.set(lookup.name, run);
  }
  if (!decoders.size) return { text: source, replaced: 0, left: 0 };

  const scopes = new Map();
  const scopeOf = (fn) => scopes.get(fn) ?? scopes.set(fn, declared(fn)).get(fn);
  const resolve = (name, parents, depth = 0) => {
    if (depth > 8) return null;
    for (let i = parents.length - 1; i >= 0; i--) {
      const scope = parents[i];
      if (scope.type !== 'Program' && !FUNCTIONS.has(scope.type)) continue;
      const names = scopeOf(scope);
      if (!names.has(name)) continue;
      if (scope.type === 'Program' && decoders.has(name)) return decoders.get(name);
      const from = names.get(name);
      return typeof from === 'string' ? resolve(from, parents.slice(0, i + 1), depth + 1) : null;
    }
    return null;
  };

  const edits = [];
  let left = 0;
  each(ast, (node, parents) => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
    const decoder = resolve(node.callee.name, parents);
    if (!decoder) return;
    const number = node.arguments[0];
    if (number?.type !== 'Literal' || typeof number.value !== 'number') return void left++;
    const value = decoder(number.value);
    if (typeof value !== 'string') return void left++;
    const parent = parents.at(-1);
    const member = IDENT.test(value);
    if (member && parent.type === 'MemberExpression' && parent.computed && parent.property === node) {
      const open = source.lastIndexOf('[', node.start);
      const from = parent.optional ? source.lastIndexOf('?.', open) : open;
      edits.push([from, parent.end, `${parent.optional ? '?.' : '.'}${value}`]);
    } else if (member && ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) && parent.computed && parent.key === node
      && source[node.start - 1] === '[' && source[node.end] === ']') {
      edits.push([node.start - 1, node.end + 1, `${/[\w$]/.test(source[node.start - 2] ?? '') ? ' ' : ''}${value}`]);
    } else edits.push([node.start, node.end, JSON.stringify(value)]);
  });
  let text = source;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, start) + replacement + text.slice(end);
  return { text, replaced: edits.length, left };
}
