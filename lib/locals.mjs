import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import { alignTokens, tokenize } from './align.mjs';

const traverse = _traverse.default ?? _traverse;
const SHORT = /^[A-Za-z_$][\w$]?$/;

function occurrences(text) {
  const ast = parse(text, { sourceType: 'script', allowReturnOutsideFunction: true, errorRecovery: true });
  const found = new Map();
  const globals = [];
  traverse(ast, {
    Identifier(path) {
      const { node, parent } = path;
      if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.property === node && !parent.computed) return;
      if ((parent.type === 'ObjectProperty' || parent.type === 'ObjectMethod') && parent.key === node && !parent.computed) return;
      if (/^Class(Method|PrivateMethod|Property|PrivateProperty|AccessorProperty)$/.test(parent.type) && parent.key === node && !parent.computed) return;
      if (/^(LabeledStatement|BreakStatement|ContinueStatement)$/.test(parent.type)) return;
      if (parent.type === 'MetaProperty' || parent.type === 'PrivateName') return;
      const binding = path.scope.getBinding(node.name);
      const shorthand = (parent.type === 'ObjectProperty' && parent.shorthand && parent.value === node)
        || (parent.type === 'AssignmentPattern' && parent.left === node && path.parentPath.parent.type === 'ObjectProperty' && path.parentPath.parent.shorthand);
      if (!binding) return void globals.push({ name: node.name, scope: path.scope });
      found.set(node.start, { start: node.start, end: node.end, binding, scope: path.scope, shorthand, name: node.name });
    },
  });
  return { found, globals };
}

const local = (binding) => binding.scope.path.type !== 'Program' && binding.kind !== 'local' && SHORT.test(binding.identifier.name);

export function alignLocals(baseText, theirsText) {
  let base;
  let theirs;
  try {
    base = occurrences(baseText);
    theirs = occurrences(theirsText);
  } catch {
    return theirsText;
  }
  const [a, b] = [tokenize(baseText), tokenize(theirsText)];
  const votes = new Map();
  for (const [i, j] of alignTokens(a, b)) {
    const x = base.found.get(a[i].start);
    const y = theirs.found.get(b[j].start);
    if (!x || !y || !local(x.binding) || !local(y.binding)) continue;
    let tally = votes.get(y.binding);
    if (!tally) votes.set(y.binding, (tally = new Map()));
    tally.set(x.name, (tally.get(x.name) ?? 0) + 1);
  }
  const target = new Map();
  for (const [binding, tally] of votes) {
    const [name] = [...tally].sort((p, q) => q[1] - p[1])[0];
    if (name !== binding.identifier.name && SHORT.test(name)) target.set(binding, name);
  }
  const byBinding = new Map();
  for (const o of theirs.found.values()) {
    if (!byBinding.has(o.binding)) byBinding.set(o.binding, []);
    byBinding.get(o.binding).push(o);
  }
  const newName = (binding) => target.get(binding) ?? binding.identifier.name;
  for (let round = 0; round < 50; round++) {
    const drop = new Set();
    const clash = (x, y) => {
      if (target.has(x)) drop.add(x);
      else if (target.has(y)) drop.add(y);
    };
    for (const [binding, list] of byBinding) {
      const name = newName(binding);
      for (const o of list) {
        for (let s = o.scope; s; s = s.parent) {
          for (const other of Object.values(s.bindings)) if (other !== binding && newName(other) === name) clash(other, binding);
          if (s === binding.scope) break;
        }
      }
    }
    for (const g of theirs.globals) {
      for (let s = g.scope; s; s = s.parent) for (const other of Object.values(s.bindings)) if (target.get(other) === g.name) drop.add(other);
    }
    if (!drop.size) break;
    for (const binding of drop) target.delete(binding);
  }
  const edits = [];
  for (const [binding, name] of target) {
    for (const o of byBinding.get(binding) ?? []) edits.push([o.start, o.end, o.shorthand ? `${o.name}: ${name}` : name]);
  }
  let text = theirsText;
  for (const [start, end, replacement] of edits.sort((p, q) => q[0] - p[0])) text = text.slice(0, start) + replacement + text.slice(end);
  return text;
}
