// One unit of the bundle to one source file: readable statements, source names, formatted.
import { parse } from '@babel/parser';
import _generate from '@babel/generator';
import _traverse from '@babel/traverse';
import * as esbuild from 'esbuild';
import * as prettier from 'prettier';
import { makeReadable } from './readable.mjs';
import { applyNames } from './names.mjs';

const generate = _generate.default ?? _generate;
const traverse = _traverse.default ?? _traverse;

export const PRETTIER = { parser: 'babel', printWidth: 120, objectWrap: 'collapse' };
const parseUnit = (text) => parse(text, { sourceType: 'module' });
const print = (ast) => generate(ast, { comments: false }).code;
export const minified = (code) =>
  esbuild.transformSync(code, {
    minifyWhitespace: true,
    minifySyntax: true,
    format: 'esm',
    target: 'esnext',
    legalComments: 'none',
    charset: 'utf8',
  }).code;

const MEMBERS = new Set([
  'ClassMethod',
  'ClassPrivateMethod',
  'ClassProperty',
  'ClassPrivateProperty',
  'ClassAccessorProperty',
  'StaticBlock',
  'FunctionDeclaration',
]);

function members(ast) {
  const found = [];
  traverse(ast, {
    enter(path) {
      if (!MEMBERS.has(path.node.type)) return;
      found.push(path.node);
      path.skip();
    },
  });
  return found;
}

const LEAST = { statements: false, returns: false, declarations: false, arrows: false };

// The most readable form of a unit that still minifies to the same program. A member that does not come back from it
// only gets its literals written out, or stays as the vendor has it; `kept` counts those.
function readable(text) {
  const expected = minified(print(parseUnit(text)));
  const attempt = (simple, raw = []) => {
    const ast = parseUnit(text);
    const list = members(ast);
    const pick = (indexes) => new Set(indexes.map((i) => list[i]));
    makeReadable(ast, { skip: pick([...simple, ...raw]) });
    if (simple.length) makeReadable(ast, { ...LEAST, skip: pick([...list.keys()].filter((i) => !simple.includes(i))) });
    return minified(print(ast)) === expected ? ast : null;
  };
  const whole = attempt([]);
  if (whole) return { ast: whole, kept: 0 };
  const all = [...members(parseUnit(text)).keys()];
  const bad = all.filter(
    (i) =>
      !attempt(
        [],
        all.filter((j) => j !== i),
      ),
  );
  if (!bad.length) return { ast: parseUnit(text), kept: -1 };
  const raw = bad.filter(
    (i) =>
      !attempt(
        [i],
        all.filter((j) => j !== i),
      ),
  );
  const ast = attempt(
    bad.filter((i) => !raw.includes(i)),
    raw,
  );
  return ast ? { ast, kept: raw.length } : { ast: parseUnit(text), kept: -1 };
}

export async function renderUnit(text, maps) {
  const { ast, kept } = readable(text);
  applyNames(ast, maps);
  return { code: await prettier.format(print(ast), PRETTIER), kept };
}

// The names of a program the bundle carries as text: its classes by their ids, and its own copy of the name helper.
function programNames(ast, ids) {
  const names = new Map();
  for (const { id, init } of ast.program.body.flatMap((s) =>
    s.type === 'VariableDeclaration' ? s.declarations : [],
  )) {
    if (
      init?.type === 'ArrowFunctionExpression' &&
      init.body.type === 'CallExpression' &&
      init.body.arguments[1]?.value === 'name'
    ) {
      names.set(id.name, '__name').set(init.body.callee.name, '__defineProperty');
    }
    if (init?.type !== 'ClassExpression') continue;
    for (const { type, body } of init.body.body) {
      const call = type === 'StaticBlock' ? body[0]?.expression : null;
      const own =
        call?.type === 'CallExpression' && call.arguments[0]?.type === 'ThisExpression'
          ? call.arguments[1]?.value
          : null;
      if (own) names.set(id.name, ids.get(own) ?? own);
    }
  }
  return names;
}

export async function renderProgram(text, { members, ids }) {
  const { ast } = readable(text);
  applyNames(ast, { bindings: programNames(ast, ids), members, ids });
  return prettier.format(print(ast), PRETTIER);
}
