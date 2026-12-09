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
export const minified = (code) => esbuild.transformSync(code, { minifyWhitespace: true, minifySyntax: true, format: 'esm', target: 'esnext', legalComments: 'none', charset: 'utf8' }).code;

const MEMBERS = new Set(['ClassMethod', 'ClassPrivateMethod', 'ClassProperty', 'ClassPrivateProperty', 'ClassAccessorProperty', 'StaticBlock', 'FunctionDeclaration']);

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

function readable(text) {
  const expected = minified(print(parseUnit(text)));
  const attempt = (skip) => {
    const ast = parseUnit(text);
    const list = members(ast);
    makeReadable(ast, { skip: new Set([...skip].map((i) => list[i])) });
    return minified(print(ast)) === expected ? ast : null;
  };
  let ast = attempt([]);
  if (ast) return { ast, kept: 0 };
  const count = members(parseUnit(text)).length;
  const all = [...Array(count).keys()];
  const bad = all.filter((i) => !attempt(all.filter((j) => j !== i)));
  ast = bad.length ? attempt(bad) : null;
  if (ast) return { ast, kept: bad.length };
  return { ast: parseUnit(text), kept: -1 };
}

export async function renderUnit(text, maps) {
  const { ast, kept } = readable(text);
  applyNames(ast, maps);
  return { code: await prettier.format(print(ast), PRETTIER), kept };
}

function registeredClasses(ast, ids) {
  const names = new Map();
  for (const statement of ast.program.body) {
    for (const declarator of statement.type === 'VariableDeclaration' ? statement.declarations : []) {
      if (declarator.init?.type !== 'ClassExpression' || declarator.id.type !== 'Identifier') continue;
      for (const member of declarator.init.body.body) {
        const call = member.type === 'StaticBlock' ? member.body[0]?.expression : null;
        const id = call?.type === 'CallExpression' && call.arguments[0]?.type === 'ThisExpression' ? call.arguments[1]?.value : null;
        if (ids.has(id)) names.set(declarator.id.name, ids.get(id));
      }
    }
  }
  return names;
}

export async function renderProgram(text, { members, ids }) {
  const { ast } = readable(text);
  applyNames(ast, { bindings: registeredClasses(ast, ids), members, ids });
  return prettier.format(print(ast), PRETTIER);
}
