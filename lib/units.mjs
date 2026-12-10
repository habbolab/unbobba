// Cuts the one-file bundle into units: runs of top-level statements that belong together and become one source file.
import * as acorn from 'acorn';

const HASHED = /_[ri][0-9a-f]{14}/;
const IDENT = /[A-Za-z_$][\w$]*/g;

function declared(statement) {
  if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') return [statement.id.name];
  if (statement.type !== 'VariableDeclaration') return [];
  return statement.declarations.flatMap((d) => (d.id.type === 'Identifier' ? [d.id.name] : []));
}

const calls = (init, name) => init?.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === name;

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
      else if (/^\(\w+,\w+\)=>\(\)=>\(\w+\|\|\w+\(\(\w+=\{exports:\{\}\}\)\.exports,\w+\),\w+\.exports\)$/.test(text)) helpers.cjs = d.id.name;
    }
  }
  if (!helpers.name || !helpers.esm || !helpers.cjs) throw new Error(`bundle helpers not recognised: ${JSON.stringify(helpers)}`);
  return helpers;
}

function classify(source, statement, helpers) {
  const text = source.slice(statement.start, statement.end);
  const game = HASHED.test(text);
  if (statement.type === 'FunctionDeclaration') return { kind: 'function', game };
  if (statement.type === 'VariableDeclaration') {
    if (statement.declarations.some((d) => calls(d.init, helpers.esm) || calls(d.init, helpers.cjs))) return { kind: 'module', game };
    const cls = statement.declarations.find((d) => d.init?.type === 'ClassExpression');
    if (cls) return { kind: 'class', game, binding: cls.id.name, own: ownName(source.slice(cls.init.start, cls.init.end)) };
    return { kind: 'variable', game };
  }
  return { kind: 'other', game };
}

export function splitUnits(source, body, helpers) {
  const units = [];
  let firstGame = body.findIndex((s) => classify(source, s, helpers).kind === 'class' && /^_i[0-9a-f]{14}$/.test(classify(source, s, helpers).own ?? ''));
  if (firstGame < 0) firstGame = body.length;
  body.forEach((statement, index) => {
    const info = classify(source, statement, helpers);
    const names = declared(statement);
    const last = units.at(-1);
    const text = source.slice(statement.start, statement.end);
    if (info.kind === 'other' && last && !names.length) {
      const used = new Set(text.match(IDENT));
      if (last.declared.some((n) => used.has(n)) || (!info.game && !last.game)) return void extend(last, statement, names, info);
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
    const startsChunk = !last || last.kind !== 'chunk' || (info.kind === 'variable' && last.hasFunction) || last.game !== info.game;
    if (startsChunk) units.push(unit('chunk', statement, names, info, index >= firstGame));
    else extend(last, statement, names, info);
  });
  return units;
}

function unit(kind, statement, names, info, inGame) {
  return {
    kind, start: statement.start, end: statement.end, statements: [[statement.start, statement.end]], declared: [...names],
    game: info.game, inGame, binding: info.binding ?? names[0] ?? null, own: info.own ?? null,
    hasFunction: info.kind === 'function', onlyFunctions: info.kind === 'function',
  };
}

function extend(target, statement, names, info) {
  target.end = statement.end;
  target.statements.push([statement.start, statement.end]);
  target.declared.push(...names);
  target.game ||= info.game;
  if (info.kind === 'function') target.hasFunction = true;
  else if (info.kind !== 'other') target.onlyFunctions = false;
  if (info.kind === 'class' || info.kind === 'module') target.own ??= info.own;
}

export function tokens(source) {
  return new Set(source.match(IDENT));
}
