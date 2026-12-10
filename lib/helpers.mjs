// The bundler gives many classes a second copy of its name helper, set up just before the class:
//   var a = Object.defineProperty, b = n((i, e) => a(i, "name", { value: e, configurable: !0 }), "__name"), C = class {
//     static { n(this, "C") } static { b(this, "C") } ... }
// The name is set by the first block already, so the copy says nothing. It is taken out of the vendor's program before
// anything else reads it, wherever its only use is such a block.
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';

const traverse = _traverse.default ?? _traverse;

const isDefine = (node) => node?.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'Object' && node.property.type === 'Identifier' && node.property.name === 'defineProperty';
const helperCallee = (node) =>
  node?.type === 'CallExpression' && node.arguments.length === 2 && node.arguments[1].type === 'StringLiteral' && node.arguments[1].value === '__name' &&
  node.arguments[0].type === 'ArrowFunctionExpression' && node.arguments[0].body.type === 'CallExpression' && node.arguments[0].body.callee.type === 'Identifier'
    ? node.arguments[0].body.callee.name
    : null;

export function dropNameHelpers(source) {
  const ast = parse(source, { sourceType: 'module' });
  const cuts = [];
  traverse(ast, {
    Program(path) {
      for (const statement of path.get('body')) {
        if (!statement.isVariableDeclaration()) continue;
        for (const declarator of statement.get('declarations')) {
          const define = declarator.node.init && helperCallee(declarator.node.init);
          if (!define || declarator.node.id.type !== 'Identifier') continue;
          const helper = path.scope.getBinding(declarator.node.id.name);
          const definer = path.scope.getBinding(define);
          if (!helper || !definer || definer.references !== 1 || !isDefine(definer.path.node.init) || helper.constantViolations.length || definer.constantViolations.length) continue;
          const blocks = helper.referencePaths.map((ref) => {
            const call = ref.parentPath;
            const statementPath = call.parentPath;
            const block = statementPath?.parentPath;
            return call.isCallExpression({ callee: ref.node }) && call.node.arguments[0]?.type === 'ThisExpression' && statementPath.isExpressionStatement() && block?.isStaticBlock() && block.node.body.length === 1 ? block.node : null;
          });
          if (!blocks.length || blocks.some((b) => !b)) continue;
          cuts.push(...blocks.map((b) => [b.start, b.end]));
          for (const d of [definer.path, declarator]) {
            const list = d.parentPath.node.declarations;
            const at = list.indexOf(d.node);
            const next = list[at + 1];
            const before = list[at - 1];
            if (next) cuts.push([d.node.start, next.start]);
            else if (before && !cuts.some(([s, e]) => s === before.start)) cuts.push([before.end, d.node.end]);
            else cuts.push([d.node.start, d.node.end]);
          }
        }
      }
      path.stop();
    },
  });
  const merged = cuts.sort((a, b) => a[0] - b[0]).filter((cut, i, all) => !all.some((other, j) => j !== i && other[0] <= cut[0] && other[1] >= cut[1] && (other[0] !== cut[0] || other[1] !== cut[1] || j < i)));
  let text = source;
  for (const [start, end] of merged.reverse()) text = text.slice(0, start) + text.slice(end);
  return text.replace(/var ;/g, '');
}
