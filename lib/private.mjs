import * as acorn from 'acorn';

const CLASS = new Set(['ClassDeclaration', 'ClassExpression']);

function className(node, parent) {
  if (node.id) return node.id.name;
  if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  if (parent?.type === 'AssignmentExpression' && parent.left.type === 'Identifier') return parent.left.name;
  return null;
}

export function publicFields(program) {
  if (!program.includes('#')) return program;
  const ast = acorn.parse(program, { ecmaVersion: 'latest', sourceType: 'module' });
  const edits = [];
  const stack = [];
  let anonymous = 0;
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    let entered = false;
    if (CLASS.has(node.type)) {
      const declared = new Set(node.body.body.filter((m) => m.key?.type === 'PrivateIdentifier').map((m) => m.key.name));
      stack.push({ name: className(node, parent) ?? `class${++anonymous}`, declared });
      entered = true;
    }
    if (node.type === 'PrivateIdentifier') {
      const owner = [...stack].reverse().find((c) => c.declared.has(node.name));
      const name = `${owner ? owner.name : 'class0'}$${node.name}`;
      const brand = parent?.type === 'BinaryExpression' && parent.operator === 'in' && parent.left === node;
      edits.push([node.start, node.end, brand ? JSON.stringify(name) : name]);
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, node);
      else if (value && typeof value.type === 'string') visit(value, node);
    }
    if (entered) stack.pop();
  };
  visit(ast, null);
  let text = program;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, start) + replacement + text.slice(end);
  return text;
}
