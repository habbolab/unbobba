// The typed signatures of the old AS3 client, by class and method, to name the parameters of the same methods here.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { walk } from './files.mjs';

const NOTHING = new Set([
  'int',
  'uint',
  'Number',
  'String',
  'Boolean',
  'Object',
  '*',
  'Array',
  'void',
  'Class',
  'Dictionary',
  'XML',
  'XMLList',
  'ByteArray',
  'Date',
  'RegExp',
  'Point',
  'Rectangle',
  'Matrix',
]);
const ALIASES = { Function: 'callback', IMessageDataWrapper: 'wrapper' };

export function typeName(type) {
  const bare = type.replace(/^.*\./, '').trim();
  if (!bare || NOTHING.has(bare) || /[<>]/.test(type)) return null;
  if (ALIASES[bare]) return ALIASES[bare];
  const name = bare.replace(/^I(?=[A-Z][a-z])/, '').replace(/^Habbo(?=[A-Z])/, '');
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || /^[A-Z0-9]+$/.test(name)) return null;
  const run = name.match(/^[A-Z]+(?=[A-Z][a-z])/)?.[0];
  return run ? run.toLowerCase() + name.slice(run.length) : name[0].toLowerCase() + name.slice(1);
}

function parseClass(text) {
  const cls = text.match(/\b(?:class|interface)\s+(\w+)/)?.[1];
  if (!cls) return null;
  const methods = new Map();
  for (const m of text.matchAll(
    /((?:\b(?:public|private|protected|internal|override|final|static)\s+)*)function\s+(?:(get|set)\s+)?(\w+)\s*\(([^)]*)\)/g,
  )) {
    const [, modifiers, accessor, rawName, list] = m;
    const isStatic = /\bstatic\b/.test(modifiers);
    const name = rawName === cls ? 'constructor' : rawName;
    const params = list.trim()
      ? list.split(',').map((p) => {
          const rest = p.trim().startsWith('...');
          return rest ? null : (p.split(':')[1] ?? '').replace(/=.*$/, '').trim();
        })
      : [];
    const key = `${isStatic ? 'static ' : ''}${accessor ? `${accessor} ` : ''}${name}`;
    methods.set(key, methods.has(key) ? null : params);
  }
  return { cls, methods };
}

export function as3Index(dir) {
  const byName = new Map();
  for (const file of walk(dir).filter((f) => f.endsWith('.as'))) {
    const name = basename(file, '.as');
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(file);
  }
  const cache = new Map();
  const load = (file) => {
    if (!cache.has(file)) cache.set(file, parseClass(readFileSync(join(dir, file), 'utf8')));
    return cache.get(file);
  };
  return (className, jsFile) => {
    const files = byName.get(className);
    if (!files?.length) return null;
    const want = jsFile
      ? jsFile
          .replace(/^game\//, 'com/sulake/habbo/')
          .replace(/^core\//, 'com/sulake/core/')
          .replace(/\.js$/, '.as')
      : null;
    const pick = files.length === 1 ? files[0] : files.find((f) => f === want);
    return pick ? load(pick) : null;
  };
}
