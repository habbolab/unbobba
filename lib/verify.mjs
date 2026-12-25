// Proof that a source tree is the vendor's program: both are minified the same way and every variable is numbered
// in the order it appears, so what is left to compare is the program itself, whatever its variables are called.
import { parse } from '@babel/parser';
import _generate from '@babel/generator';
import _traverse from '@babel/traverse';
import * as esbuild from 'esbuild';

const generate = _generate.default ?? _generate;
const traverse = _traverse.default ?? _traverse;

const KEYS = new Set(['ObjectProperty', 'ObjectMethod', 'ClassMethod', 'ClassProperty', 'ClassAccessorProperty']);
const LABELS = new Set(['LabeledStatement', 'BreakStatement', 'ContinueStatement']);
const EMBEDDED = /\bregisterProcessor\(/;
const PLAIN = {
  minifyWhitespace: true,
  minifySyntax: true,
  format: 'esm',
  target: 'esnext',
  legalComments: 'none',
  charset: 'utf8',
};

export function canonical(code) {
  const ast = parse(esbuild.transformSync(code, PLAIN).code, { sourceType: 'module' });
  const numbers = new Map();
  const privates = new Map();
  traverse(ast, {
    TemplateLiteral(path) {
      const text = path.node.expressions.length ? null : path.node.quasis[0].value.cooked;
      if (text && EMBEDDED.test(text)) path.replaceWith({ type: 'StringLiteral', value: canonical(text) });
    },
    StringLiteral(path) {
      if (EMBEDDED.test(path.node.value) && !path.node.canonical)
        path.replaceWith({ type: 'StringLiteral', value: canonical(path.node.value), canonical: true });
    },
    PrivateName(path) {
      const owner = path.findParent((p) => p.isClassBody());
      const key = `${owner?.node.start ?? -1}:${path.node.id.name}`;
      if (!privates.has(key)) privates.set(key, `p${privates.size}`);
      path.node.id.name = privates.get(key);
    },
    RegExpLiteral(path) {
      path.node.flags = [...path.node.flags].sort().join('');
    },
    Identifier(path) {
      const { node, parent } = path;
      if (
        (parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') &&
        parent.property === node &&
        !parent.computed
      )
        return;
      if (KEYS.has(parent.type) && parent.key === node && !parent.computed) {
        if (parent.type === 'ObjectProperty' && parent.shorthand) parent.shorthand = false;
        return;
      }
      if (LABELS.has(parent.type) || parent.type === 'MetaProperty' || parent.type === 'PrivateName') return;
      const binding = path.scope.getBinding(node.name);
      if (!binding) return;
      if (!numbers.has(binding)) numbers.set(binding, numbers.size);
      if (parent.type === 'ObjectProperty' && parent.shorthand && parent.value === node) parent.shorthand = false;
      node.name = '$' + numbers.get(binding);
    },
  });
  return generate(ast, { compact: true, comments: false }).code;
}

export function sameProgram(vendor, ours) {
  const [a, b] = [canonical(vendor), canonical(ours)];
  if (a === b) return null;
  let i = 0;
  while (a[i] === b[i]) i++;
  return { at: i, vendor: a.slice(Math.max(0, i - 120), i + 120), ours: b.slice(Math.max(0, i - 120), i + 120) };
}
