// A few of the vendor's modules hide their strings in a table and look them up by number. This puts the strings
// back where they are used, so those modules read and compile like the rest.
import * as acorn from 'acorn';
import { visitNodes } from './ast.mjs';
import { dropDecoders } from './unscramble.mjs';

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const IDENT = /^[A-Za-z_$][\w$]*$/;

function lookups(body) {
  const found = [];
  for (const statement of body) {
    if (statement.type !== 'FunctionDeclaration' || statement.params.length < 1) continue;
    const [first, second] = statement.body.body;
    const shift = first?.type === 'ExpressionStatement' ? first.expression : null;
    const table = second?.type === 'VariableDeclaration' ? second.declarations[0]?.init : null;
    if (
      shift?.type !== 'AssignmentExpression' ||
      shift.right?.type !== 'BinaryExpression' ||
      shift.right.operator !== '-'
    )
      continue;
    if (table?.type !== 'CallExpression' || table.callee.type !== 'Identifier') continue;
    found.push({ name: statement.id.name, node: statement, table: table.callee.name });
  }
  return found;
}

const isCallTo = (node, name) => node.type === 'CallExpression' && node.callee.name === name;

function findNode(root, test) {
  let found = null;
  visitNodes(root, (node) => {
    if (!found && test(node)) found = node;
  });
  return found;
}

const isTable = (node) =>
  node.type === 'ArrayExpression' &&
  node.elements.length > 0 &&
  node.elements.every((e) => typeof e?.value === 'string');
const isAlphabet = (node) => node.type === 'Literal' && /^abc[\w+/=]{60,}$/.test(node.value);

// Base64 with the lower case letters first.
const swapCase = (text) => text.replace(/[a-z]/gi, (c) => (c < 'a' ? c.toLowerCase() : c.toUpperCase()));
const fromBase64 = (text) => Buffer.from(swapCase(text), 'base64').toString('utf8');

const OPERATIONS = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b };

// The value of the sum a table is turned to: numbers, + - * /, and parseInt of a looked up string.
function sumOf(node, lookUp) {
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node.type === 'UnaryExpression' && node.operator === '-') return -sumOf(node.argument, lookUp);
  if (node.type === 'BinaryExpression' && OPERATIONS[node.operator])
    return OPERATIONS[node.operator](sumOf(node.left, lookUp), sumOf(node.right, lookUp));
  if (isCallTo(node, 'parseInt')) return Number.parseInt(lookUp(node.arguments[0].arguments[0].value), 10);
  throw new Error(`a string table is turned by a ${node.type}`);
}

// The function that gives the string of a number, read from the code without running any of it: the table, the
// number the lookup takes off, how a string is written, and the sum that says how far the table is turned.
function decoderOf(body, lookup) {
  const table = body.find((s) => s.type === 'FunctionDeclaration' && s.id.name === lookup.table);
  const turn = body.find(
    (s) =>
      s.type === 'ExpressionStatement' &&
      s.expression.type === 'CallExpression' &&
      FUNCTIONS.has(s.expression.callee.type) &&
      s.expression.arguments[0]?.name === lookup.table,
  )?.expression;
  if (!table || !turn) return null;
  const strings = findNode(table, isTable)?.elements.map((e) => e.value);
  const offset = lookup.node.body.body[0].expression.right.right.value;
  if (!strings || typeof offset !== 'number') return null;
  const decode = findNode(lookup.node, isAlphabet) ? fromBase64 : (text) => text;
  const lookUp = (number) => decode(strings[number - offset]);

  const [target, goal] = [turn.callee.params[1].name, turn.arguments[1].value];
  const test = findNode(
    turn.callee,
    (node) =>
      node.type === 'BinaryExpression' && node.operator === '===' && [node.left.name, node.right.name].includes(target),
  );
  const side = test?.left.name === target ? test.right : test?.left;
  const sum =
    side?.type === 'Identifier'
      ? findNode(turn.callee, (node) => node.type === 'VariableDeclarator' && node.id.name === side.name)?.init
      : side;
  if (!sum) return null;
  for (let turned = 0; turned < strings.length; turned++) {
    if (sumOf(sum, lookUp) === goal) return lookUp;
    strings.push(strings.shift());
  }
  throw new Error(`the string table ${lookup.table} never adds up to ${goal}`);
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
    if (node.type === 'VariableDeclarator')
      pattern(node.id, node.init?.type === 'Identifier' ? node.init.name : undefined);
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
  const decoders = new Map();
  const spent = [];
  for (const lookup of lookups(ast.body)) {
    const decoder = decoderOf(ast.body, lookup);
    if (!decoder) continue;
    decoders.set(lookup.name, decoder);
    spent.push(lookup);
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
  visitNodes(ast, (node, parents) => {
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
    } else if (
      member &&
      ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) &&
      parent.computed &&
      parent.key === node &&
      source[node.start - 1] === '[' &&
      source[node.end] === ']'
    ) {
      edits.push([node.start - 1, node.end + 1, `${/[\w$]/.test(source[node.start - 2] ?? '') ? ' ' : ''}${value}`]);
    } else edits.push([node.start, node.end, JSON.stringify(value)]);
  });
  let text = source;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, start) + replacement + text.slice(end);
  return { text: left ? text : dropDecoders(text, spent), replaced: edits.length, left };
}
