// Turns minified statements back into the plain form a person writes: one statement per line, if/else instead of
// && || ?: chains, true/false, one declaration per variable. The minifier turns every one of them back, which
// `verify` proves for the whole bundle.
import _traverse from '@babel/traverse';
import * as t from '@babel/types';

const traverse = _traverse.default ?? _traverse;

const isStatementList = (path) =>
  Array.isArray(path.container) &&
  (path.parentPath.isBlockStatement() ||
    path.parentPath.isProgram() ||
    path.parentPath.isStaticBlock() ||
    path.parentPath.isSwitchCase());

const block = (node) => (t.isBlockStatement(node) ? node : t.blockStatement([node]));

function unfold(expr) {
  if (t.isSequenceExpression(expr)) return expr.expressions.map((e) => t.expressionStatement(e));
  if (t.isLogicalExpression(expr) && expr.operator === '&&' && !isNot(expr.left))
    return [t.ifStatement(expr.left, block(t.expressionStatement(expr.right)))];
  if (t.isLogicalExpression(expr) && expr.operator === '||' && !isNot(expr.left) && !isEquality(expr.left))
    return [t.ifStatement(t.unaryExpression('!', expr.left), block(t.expressionStatement(expr.right)))];
  if (t.isConditionalExpression(expr))
    return [
      t.ifStatement(
        expr.test,
        block(t.expressionStatement(expr.consequent)),
        block(t.expressionStatement(expr.alternate)),
      ),
    ];
  return null;
}

// The minifier writes `if (!a) b` as `a || b` and folds a negated comparison, so these two shapes would not come
// back as they were; they stay as the expression they are.
const isNot = (expr) => t.isUnaryExpression(expr) && expr.operator === '!';
const isEquality = (expr) => t.isBinaryExpression(expr) && ['==', '!=', '===', '!=='].includes(expr.operator);

export function makeReadable(ast, options = {}) {
  const on = { literals: true, statements: true, returns: true, declarations: true, arrows: true, ...options };
  const skip = options.skip ?? new Set();
  traverse(ast, {
    enter(path) {
      if (skip.has(path.node)) path.skip();
    },
    UnaryExpression(path) {
      const { operator, argument } = path.node;
      if (!on.literals) return;
      if (operator === '!' && t.isNumericLiteral(argument) && (argument.value === 0 || argument.value === 1)) {
        path.replaceWith(t.booleanLiteral(argument.value === 0));
      } else if (
        operator === 'void' &&
        t.isNumericLiteral(argument) &&
        argument.value === 0 &&
        !path.scope.hasBinding('undefined')
      ) {
        path.replaceWith(t.identifier('undefined'));
      }
    },
    ExpressionStatement(path) {
      if (!on.statements) return;
      const parts = unfold(path.node.expression);
      if (!parts) return;
      if (isStatementList(path)) path.replaceWithMultiple(parts);
      else path.replaceWith(parts.length === 1 ? parts[0] : t.blockStatement(parts));
    },
    ReturnStatement(path) {
      if (!on.returns) return;
      const arg = path.node.argument;
      if (!t.isSequenceExpression(arg)) return;
      const last = arg.expressions.pop();
      const parts = [...arg.expressions.map((e) => t.expressionStatement(e)), t.returnStatement(last)];
      if (isStatementList(path)) path.replaceWithMultiple(parts);
      else path.replaceWith(t.blockStatement(parts));
    },
    IfStatement(path) {
      if (!on.statements) return;
      const { test } = path.node;
      if (!t.isSequenceExpression(test) || !isStatementList(path)) return;
      const last = test.expressions.pop();
      path.node.test = last;
      path.insertBefore(test.expressions.map((e) => t.expressionStatement(e)));
    },
    VariableDeclaration(path) {
      if (!on.declarations) return;
      const { declarations, kind } = path.node;
      if (declarations.length < 2 || !isStatementList(path)) return;
      path.replaceWithMultiple(declarations.map((d) => t.variableDeclaration(kind, [d])));
    },
    ArrowFunctionExpression(path) {
      if (!on.arrows) return;
      const { body } = path.node;
      if (!t.isSequenceExpression(body)) return;
      const last = body.expressions.pop();
      path.node.body = t.blockStatement([
        ...body.expressions.map((e) => t.expressionStatement(e)),
        t.returnStatement(last),
      ]);
    },
  });
  return ast;
}
