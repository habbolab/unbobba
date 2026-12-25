// What the vendor's build adds to its program without changing what it does. It is taken out before anything else
// reads the bundle, so neither the source nor a comparison of two releases shows it.
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import * as acorn from 'acorn';

const traverse = _traverse.default ?? _traverse;

const isNamed = (node, name) => node?.type === 'Identifier' && node.name === name;

function programScope(source) {
  let program;
  traverse(parse(source, { sourceType: 'module' }), {
    Program(path) {
      program = path;
      path.stop();
    },
  });
  return program;
}

// Makes the edits, each [start, end, replacement]; one inside another goes with it.
function apply(source, edits) {
  let out = '';
  let at = 0;
  for (const [start, end, replacement = ''] of edits.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    if (start < at) continue;
    out += source.slice(at, start) + replacement;
    at = end;
  }
  return out + source.slice(at);
}

// The edits that take declarators out of their declarations, the whole statement when none is left.
function declaratorCuts(declarators) {
  const byStatement = new Map();
  for (const path of declarators) {
    const statement = path.parentPath.node;
    byStatement.set(statement, (byStatement.get(statement) ?? new Set()).add(path.node));
  }
  return [...byStatement].flatMap(([{ declarations, start, end }, gone]) => {
    const kept = declarations.filter((d) => !gone.has(d));
    if (!kept.length) return [[start, end]];
    return declarations.flatMap((d, i) => {
      if (!gone.has(d)) return [];
      return declarations.slice(i + 1).some((next) => !gone.has(next))
        ? [[d.start, declarations[i + 1].start]]
        : [[declarations[i - 1].end, d.end]];
    });
  });
}

const isDefineProperty = (node) =>
  node?.type === 'MemberExpression' && isNamed(node.object, 'Object') && isNamed(node.property, 'defineProperty');

// var a = Object.defineProperty, b = n((i, e) => a(i, "name", { value: e, configurable: !0 }), "__name")
function copiedHelper(declarator) {
  const { init } = declarator.node;
  if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.arguments[1]?.value !== '__name')
    return null;
  const call = init.arguments[0].body;
  const definer =
    call?.type === 'CallExpression' && call.callee.type === 'Identifier'
      ? declarator.scope.getBinding(call.callee.name)
      : null;
  if (definer?.references !== 1 || !isDefineProperty(definer.path.node.init)) return null;
  const helper = declarator.scope.getBinding(declarator.node.id.name);
  const calls = helper.referencePaths.every((ref) => ref.parentPath.isCallExpression({ callee: ref.node }));
  return calls && !helper.constantViolations.length ? { original: init.callee.name, definer, helper } : null;
}

// The bundler gives many modules a second copy of its name helper. A class it names a second time loses the second
// block; everything else is named by the helper the bundle starts with.
export function dropNameHelpers(source) {
  const program = programScope(source);
  const edits = [];
  const gone = [];
  for (const statement of program.get('body')) {
    if (!statement.isVariableDeclaration()) continue;
    for (const declarator of statement.get('declarations')) {
      const copy = copiedHelper(declarator);
      if (!copy) continue;
      gone.push(copy.definer.path, declarator);
      for (const ref of copy.helper.referencePaths) {
        const block = ref.findParent((p) => p.isStaticBlock());
        const only =
          block?.node.body.length === 1 &&
          block.node.body[0].expression === ref.parent &&
          ref.parent.arguments[0].type === 'ThisExpression';
        edits.push(only ? [block.node.start, block.node.end] : [ref.node.start, ref.node.end, copy.original]);
      }
    }
  }
  return apply(source, [...edits, ...declaratorCuts(gone)]);
}

// The string tables and decoders that decodeStrings has put back into the code. Nothing reads them any more but
// themselves, the call that turns the table, and variables that hold a decoder and are never used.
export function dropDecoders(source, decoders) {
  const program = programScope(source);
  const edits = [];
  const gone = [];
  const functions = decoders.flatMap(({ name, table }) => [name, table]).map((name) => program.scope.getBinding(name));
  const isOwn = (path) => functions.some((f) => path.findParent((p) => p.node === f.path.node));
  const turns = (path) =>
    path.findParent(
      (p) =>
        p.isExpressionStatement() &&
        p.parentPath.isProgram() &&
        p.node.expression.type === 'CallExpression' &&
        p.node.expression.arguments.some((arg) => functions.some((f) => isNamed(arg, f.identifier.name))),
    );
  const drop = (binding) => {
    for (const ref of binding.referencePaths) {
      if (isOwn(ref)) continue;
      const turn = turns(ref);
      if (turn) edits.push([turn.node.start, turn.node.end]);
      else if (ref.parentPath.isVariableDeclarator({ init: ref.node }) && ref.parent.id.type === 'Identifier') {
        gone.push(ref.parentPath);
        drop(ref.scope.getBinding(ref.parent.id.name));
      } else throw new Error(`${binding.identifier.name} still decodes strings at ${ref.node.start}`);
    }
  };
  for (const binding of functions) {
    edits.push([binding.path.node.start, binding.path.node.end]);
    drop(binding);
  }
  return apply(source, [...edits, ...declaratorCuts(gone)]);
}

const STORED_KEY = /^[A-Za-z]{5}$/;
const MAY_STORE = /[{,][A-Za-z]{5}:(?:"|[\w$]+\(function\()/;
const SHUFFLED = /"\d+(?:\|\d+)+"\.split\("\|"\)/;
const PRECEDENCE = [
  ['??', '||'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!=', '===', '!=='],
  ['<', '>', '<=', '>=', 'in', 'instanceof'],
  ['<<', '>>', '>>>'],
  ['+', '-'],
  ['*', '/', '%'],
  ['**'],
];
const LOOSE = /^(Assignment|Conditional|ArrowFunction|Sequence|Yield)Expression$/;
const OPERATION = /^(Binary|Logical)Expression$/;
const OPPOSITE = { '==': '!=', '!=': '==', '===': '!==', '!==': '===' };
const isNegated = (path) => path.parentPath.isUnaryExpression({ operator: '!' });
const rank = (operator) => PRECEDENCE.findIndex((level) => level.includes(operator));
const mixes = (a, b) =>
  (a === '??') !== (b === '??') && [a, b].every((operator) => ['??', '||', '&&'].includes(operator));

// What a property of such an object stands for: a text, an operation on two values, or a call passed on.
function storedValue({ key, value, computed }) {
  if (computed || !STORED_KEY.test(key?.name ?? '')) return null;
  if (value?.type === 'StringLiteral') return { text: value };
  const fn = value?.type === 'CallExpression' && value.arguments[1]?.value === key.name ? value.arguments[0] : null;
  const body = fn?.type === 'FunctionExpression' && fn.body.body.length === 1 ? fn.body.body[0].argument : null;
  if (!body) return null;
  const params = fn.params.map((param) => param.name);
  const inOrder = (nodes) => nodes.length === params.length && nodes.every((node, i) => isNamed(node, params[i]));
  if (OPERATION.test(body.type) && inOrder([body.left, body.right])) return { operator: body.operator };
  if (body.type === 'CallExpression' && inOrder([body.callee, ...body.arguments])) return { call: true };
  return null;
}

function storedValues(object) {
  if (object?.type !== 'ObjectExpression' || !object.properties.length) return null;
  const values = new Map(object.properties.map((property) => [property.key?.name, storedValue(property)]));
  if ([...values.values()].includes(null)) return null;
  const scrambled = [...values].some(([key, value]) => !value.text || /[A-Z]/.test(key));
  return scrambled ? values : null;
}

// Rewrites the top-level statements a pattern occurs in, each on its own, until nothing in it changes any more.
function rewriteStatements(source, pattern, rewrite) {
  const { body } = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  let out = '';
  let at = 0;
  for (const { start, end } of body) {
    let text = source.slice(start, end);
    if (!pattern.test(text)) continue;
    for (let before; before !== text;) [before, text] = [text, rewrite(text)];
    out += source.slice(at, start) + text;
    at = end;
  }
  return out + source.slice(at);
}

// The vendor's build cuts some functions into the cases of a switch, run in the order a text gives:
//   let t = "1|0".split("|"), r = 0; for (;;) { switch (t[r++]) { case "0": b(); continue; case "1": a(); continue } break }
export const straightenOrder = (source) => rewriteStatements(source, SHUFFLED, straightenStatement);

function straightenStatement(source) {
  const program = programScope(source);
  const edits = [];
  program.traverse({
    ForStatement(path) {
      const [choice, stop] = path.node.body.body ?? [];
      const picked = choice?.type === 'SwitchStatement' && stop?.type === 'BreakStatement' ? choice.discriminant : null;
      if (picked?.type !== 'MemberExpression' || picked.property.type !== 'UpdateExpression') return;
      const [list, step] = [picked.object, picked.property.argument].map((node) => path.scope.getBinding(node.name));
      const text = list?.path.node.init?.callee?.object?.value;
      if (typeof text !== 'string' || step?.path.node.init?.value !== 0) return;
      const cases = new Map(
        choice.cases.map(({ test, consequent }) => [
          test.value,
          consequent.filter((node) => node.type !== 'ContinueStatement'),
        ]),
      );
      const lines = text
        .split('|')
        .flatMap((name) => cases.get(name).map((node) => source.slice(node.start, node.end)));
      edits.push([path.node.start, path.node.end, lines.join('')], ...declaratorCuts([list.path, step.path]));
      path.stop();
    },
  });
  return apply(source, edits);
}

// The vendor's build moves operations and texts out of some functions into an object with random keys, others every
// release: { hgceT: (a, b) => a >= b } and stored.hgceT(x, y). They go back to where they are used.
export const foldStoredValues = (source) => rewriteStatements(source, MAY_STORE, foldStatement);

function foldStatement(source) {
  const program = programScope(source);
  const folds = new Map();
  const gone = [];
  const fold = (member, values) => {
    const { node, parent } = member;
    const value = node.computed ? null : values.get(node.property.name);
    if (!value) return false;
    if (value.text) folds.set(node, { node, value });
    else if (parent.type === 'CallExpression' && parent.callee === node) {
      const call = member.parentPath;
      const opposite = isNegated(call) && OPPOSITE[value.operator];
      if (opposite)
        folds.set(call.parent, {
          node: call.parent,
          call: parent,
          value: { operator: opposite },
          around: call.parentPath,
        });
      else folds.set(parent, { node: parent, call: parent, value, around: call });
    } else return false;
    return true;
  };
  program.traverse({
    VariableDeclarator(path) {
      const values = path.node.id.type === 'Identifier' ? storedValues(path.node.init) : null;
      const binding = values && path.scope.getBinding(path.node.id.name);
      if (!binding || binding.constantViolations.length) return;
      const members = binding.referencePaths.map((ref) => ref.parentPath);
      if (
        !members.every(
          (member, i) => member.isMemberExpression() && member.node.object === binding.referencePaths[i].node,
        )
      )
        return;
      if (members.every((member) => fold(member, values))) gone.push(path);
    },
    MemberExpression(path) {
      const values = storedValues(path.node.object);
      if (values) fold(path, values);
    },
  });
  const edits = [...folds.values()];
  for (const [start, end] of declaratorCuts(gone)) edits.push({ node: { start, end }, cut: true });
  edits.sort((a, b) => a.node.start - b.node.start || b.node.end - a.node.end);

  const operatorOf = (node) => folds.get(node)?.value.operator ?? (OPERATION.test(node.type) ? node.operator : null);
  const loose = (node, operator, right) => {
    const inner = operatorOf(node);
    if (!inner) return LOOSE.test(node.type);
    return rank(inner) < rank(operator) || (rank(inner) === rank(operator) && right) || mixes(inner, operator);
  };
  const text = (start, end) => {
    let out = '';
    let at = start;
    for (const edit of edits) {
      if (
        edit.node.start < at ||
        edit.node.end > end ||
        (edit.node.start === start && edit.node.end === end && edit.open)
      )
        continue;
      edit.open = true;
      out += source.slice(at, edit.node.start);
      const piece = folded(edit);
      out += /[\w$]$/.test(out) && /^[\w$]/.test(piece) ? ` ${piece}` : piece;
      edit.open = false;
      at = edit.node.end;
    }
    return out + source.slice(at, end);
  };
  const operand = (node, operator, right) =>
    loose(node, operator, right) ? `(${text(node.start, node.end)})` : text(node.start, node.end);
  const folded = ({ node, call, value, around, cut }) => {
    if (cut) return '';
    if (value.text) return source.slice(value.text.start, value.text.end);
    const args = call.arguments;
    if (value.call)
      return `${text(args[0].start, args[0].end)}(${args
        .slice(1)
        .map((arg) => text(arg.start, arg.end))
        .join(',')})`;
    const operation = `${operand(args[0], value.operator, false)}${value.operator}${operand(args[1], value.operator, true)}`;
    const { parent } = around;
    const outer = operatorOf(parent);
    const isArgument = folds.has(parent) && parent.callee !== node;
    const tight = outer
      ? !isArgument && loose(node, outer, parent.right === node)
      : /^(Unary|Await|Update|Spread|TaggedTemplate)/.test(parent.type) ||
        parent.object === node ||
        (parent.callee === node && !folds.has(parent));
    return tight ? `(${operation})` : operation;
  };
  return text(0, source.length);
}

// Error texts of the message classes start with a number the build draws anew every release.
export const dropErrorSalts = (source) => source.replace(/(\bError\(`)[0-9a-f]{16} /g, '$1');

// The program without anything of the above.
export const unscramble = (source) => dropErrorSalts(dropNameHelpers(foldStoredValues(straightenOrder(source))));
