// The source tree back to one bundle: the files in their order, the vendor's member names put back, minified.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { LICENSES, ORDER } from './import.mjs';
import { rewrite } from './names.mjs';
import { publicFields } from './private.mjs';

const OUTPUT = { format: 'esm', target: 'esnext', legalComments: 'none', charset: 'utf8' };

export function order(code) {
  return readFileSync(join(code, ORDER), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export function assemble(code, names, { minify = true, vendorNames = true } = {}) {
  const flip = (object) => new Map(Object.entries(object ?? {}).map(([vendor, name]) => [name, vendor]));
  const members = flip(names.members);
  const strings = new Map([...members, ...flip(names.ids)]);
  const read = (path) => {
    const text = readFileSync(join(code, path), 'utf8');
    return vendorNames ? rewrite(text, { members, strings }, path) : text;
  };
  return order(code).map(read).join('\n').replace(/__OC_PROGRAM__\(\s*"([^"]+)"\s*\)/g, (_, path) => {
    const script = esbuild.transformSync(read(path), { ...OUTPUT, minify }).code.trim();
    return `\`${script.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\``;
  });
}

export function compile(code, names, { release, date, commit = '', bundles = [], readable = false, packed = false }) {
  const define = {
    __OC_RELEASE__: JSON.stringify(release), __OC_BUILD_DATE__: JSON.stringify(date),
    __OC_COMMIT__: JSON.stringify(commit), __OC_BUNDLES__: JSON.stringify(bundles), __OC_PACKED__: JSON.stringify(packed),
  };
  const program = publicFields(assemble(code, names, { minify: !readable, vendorNames: false }));
  const entry = 'var __ocScriptUrl = typeof document != "undefined" && document.currentScript ? document.currentScript.src : typeof location != "undefined" ? location.href : "";\n';
  const script = esbuild.transformSync(entry + program, { ...OUTPUT, format: 'iife', define: { ...define, 'import.meta.url': '__ocScriptUrl' }, minify: !readable }).code;
  const licenses = readFileSync(join(code, LICENSES), 'utf8').trim().replace(/\*\//g, '* /');
  return `${script}/*! ${licenses}\n*/\n`;
}
