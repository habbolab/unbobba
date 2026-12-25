// Cuts the one-file bundle into units: runs of top-level statements that belong together and become one source file.
import * as acorn from 'acorn';
import { visitNodes } from './ast.mjs';
import { ID_HASH } from './names.mjs';

const HASHED = /_[ri][0-9a-f]{14}/;
const IDENT = /[A-Za-z_$][\w$]*/g;

function patternNames(node) {
  if (!node) return [];
  if (node.type === 'Identifier') return [node.name];
  if (node.type === 'ObjectPattern') return node.properties.flatMap((p) => patternNames(p.value ?? p.argument));
  if (node.type === 'ArrayPattern') return node.elements.flatMap(patternNames);
  return patternNames(node.left ?? node.argument);
}

// Each thing a statement declares: its name and where it is.
function declared(statement) {
  const { type, id, declarations } = statement;
  if (type === 'FunctionDeclaration' || type === 'ClassDeclaration')
    return [{ name: id.name, start: statement.start, end: statement.end }];
  if (type !== 'VariableDeclaration') return [];
  return declarations.flatMap(({ id: pattern, start, end }) =>
    patternNames(pattern).map((name) => ({ name, start, end })),
  );
}

// The class a statement of several is about: the first, unless a later one makes that a mere helper.
const HELPER_RATIO = 4;
const length = ({ start, end }) => end - start;
const mainClass = (classes) =>
  classes.reduce((main, other) => (length(other) > HELPER_RATIO * length(main) ? other : main));

const calls = (init, name) =>
  init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === name;

function ownName(text) {
  return text.match(/static\s*\{\s*[\w$]+\(this,\s*"([^"]+)"\)/)?.[1] ?? null;
}

export function parseBundle(source) {
  return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
}

export function findHelpers(source, body) {
  const helpers = {};
  for (const statement of body.slice(0, 20)) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const d of statement.declarations) {
      const text = d.init ? source.slice(d.init.start, d.init.end) : '';
      if (/^\(\w+,\w+\)=>\w+\(\w+,"name",\{value:\w+,configurable:!0\}\)$/.test(text)) helpers.name = d.id.name;
      else if (/^\(\w+,\w+\)=>\(\)=>\(\w+&&\(\w+=\w+\(\w+=0\)\),\w+\)$/.test(text)) helpers.esm = d.id.name;
      else if (/^\(\w+,\w+\)=>\(\)=>\(\w+\|\|\w+\(\(\w+=\{exports:\{\}\}\)\.exports,\w+\),\w+\.exports\)$/.test(text))
        helpers.cjs = d.id.name;
    }
  }
  if (!helpers.name || !helpers.esm || !helpers.cjs)
    throw new Error(`bundle helpers not recognised: ${JSON.stringify(helpers)}`);
  return helpers;
}

function classify(source, statement, helpers) {
  const text = source.slice(statement.start, statement.end);
  const game = HASHED.test(text);
  if (statement.type === 'FunctionDeclaration') return { kind: 'function', game };
  if (statement.type === 'VariableDeclaration') {
    if (statement.declarations.some((d) => calls(d.init, helpers.esm) || calls(d.init, helpers.cjs)))
      return { kind: 'module', game };
    const classes = statement.declarations.filter((d) => d.init?.type === 'ClassExpression');
    if (classes.length) {
      const cls = mainClass(classes);
      return { kind: 'class', game, binding: cls.id.name, own: ownName(source.slice(cls.init.start, cls.init.end)) };
    }
    return { kind: 'variable', game };
  }
  return { kind: 'other', game };
}

// Every name a unit declares, at the top or inside: a name on this list says nothing about a variable of another unit.
function declaredWithin(node) {
  const found = new Set();
  visitNodes(node, ({ type, id, params, param }) => {
    if (type === 'VariableDeclarator' || (id && /^(Function|Class)/.test(type)))
      for (const name of patternNames(id)) found.add(name);
    for (const name of [...(params ?? []), param].flatMap(patternNames)) found.add(name);
  });
  return found;
}

export function splitUnits(source, body, helpers) {
  const units = [];
  let firstGame = body.findIndex(
    (s) => classify(source, s, helpers).kind === 'class' && ID_HASH.test(classify(source, s, helpers).own ?? ''),
  );
  if (firstGame < 0) firstGame = body.length;
  body.forEach((statement, index) => {
    const info = classify(source, statement, helpers);
    const names = declared(statement);
    const last = units.at(-1);
    const text = source.slice(statement.start, statement.end);
    if (info.kind === 'other' && last && !names.length) {
      const used = new Set(text.match(IDENT));
      if (last.declared.some((n) => used.has(n)) || (!info.game && !last.game))
        return void extend(last, statement, names, info);
    }
    if (info.kind === 'class') return void units.push(unit('class', statement, names, info, index >= firstGame));
    if (info.kind === 'module') {
      if (last?.kind === 'chunk' && last.onlyFunctions && !last.game) {
        extend(last, statement, names, info);
        last.kind = 'module';
        return;
      }
      return void units.push(unit('module', statement, names, info, index >= firstGame));
    }
    const startsChunk =
      !last || last.kind !== 'chunk' || (info.kind === 'variable' && last.hasFunction) || last.game !== info.game;
    if (startsChunk) units.push(unit('chunk', statement, names, info, index >= firstGame));
    else extend(last, statement, names, info);
  });
  return units;
}

function unit(kind, statement, names, info, inGame) {
  return {
    kind,
    start: statement.start,
    end: statement.end,
    statements: [[statement.start, statement.end]],
    declared: names.map((n) => n.name),
    parts: [...names],
    game: info.game,
    inGame,
    locals: declaredWithin(statement),
    binding: info.binding ?? names[0]?.name ?? null,
    own: info.own ?? null,
    hasFunction: info.kind === 'function',
    onlyFunctions: info.kind === 'function',
  };
}

function extend(target, statement, names, info) {
  target.end = statement.end;
  target.statements.push([statement.start, statement.end]);
  target.declared.push(...names.map((n) => n.name));
  target.parts.push(...names);
  for (const name of declaredWithin(statement)) target.locals.add(name);
  target.game ||= info.game;
  if (info.kind === 'function') target.hasFunction = true;
  else if (info.kind !== 'other') target.onlyFunctions = false;
  if (info.kind === 'class' || info.kind === 'module') target.own ??= info.own;
}
