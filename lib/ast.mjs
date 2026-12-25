const POSITIONS = new Set(['type', 'start', 'end', 'loc', 'range']);

// Visits every node of an acorn or Babel tree, parents first, with the nodes around it from the outside in.
export function visitNodes(node, visit, parents = []) {
  if (typeof node?.type !== 'string') return;
  visit(node, parents);
  const around = [...parents, node];
  for (const key in node) {
    if (POSITIONS.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) visitNodes(child, visit, around);
    else visitNodes(value, visit, around);
  }
}
