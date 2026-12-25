// The source tree back to one bundle: the files in their order, with the vendor's names for members put back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { ORDER } from './import.mjs';
import { joinNumbers, messageFile } from './messages.mjs';
import { rewrite } from './names.mjs';

const OUTPUT = { format: 'esm', target: 'esnext', legalComments: 'none', charset: 'utf8', minify: true };

export function assemble(code, names) {
  const flip = (object) => Object.entries(object ?? {}).map(([vendor, name]) => [name, vendor]);
  const members = new Map(flip(names.members));
  const strings = new Map([...members, ...flip(names.ids)]);
  const numbers = (path) => () => JSON.parse(readFileSync(join(code, messageFile(path)), 'utf8'));
  const read = (path) =>
    rewrite(joinNumbers(readFileSync(join(code, path), 'utf8'), numbers(path)), { members, strings }, path);
  const files = readFileSync(join(code, ORDER), 'utf8').split('\n').filter(Boolean);
  return files
    .map(read)
    .join('\n')
    .replace(/__OC_PROGRAM__\(\s*"([^"]+)"\s*\)/g, (_, path) => {
      const script = esbuild.transformSync(read(path), OUTPUT).code.trim();
      return `\`${script.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\``;
    });
}
