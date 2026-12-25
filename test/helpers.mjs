// A small made-up bundle in the shape of the vendor's, and releases on disk that hold it.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { writeHab } from '../lib/hab.mjs';

export const HELPERS =
  'var o=Object.defineProperty;var n=(a,e)=>o(a,"name",{value:e,configurable:!0});var H=(a,e)=>()=>(a&&(e=a(a=0)),e);' +
  'var U=(a,e)=>()=>(e||a((e={exports:{}}).exports,e),e.exports);';
export const bundle = ({
  A = 'A',
  B = 'B',
  id1 = '_i00000000000001',
  id2 = '_i00000000000002',
  count = '_r00000000000001',
  bump = '_r00000000000002',
  base = '_r00000000000003',
  extra = '',
} = {}) =>
  `${HELPERS}var ${A}=class{static{n(this,"${id1}")}${count}=1;${bump}(e){return e?(this.${count}++,!0):!1}${extra}};` +
  `var ${B}=class a extends ${A}{static{n(this,"${id2}")}static ${base}=5;run(){return this.${bump}(!0),a.${base}+this.${count}}};` +
  `globalThis.result=new ${B}().run();\n/*! licence text */\n`;

export const scratch = (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'src-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
export const release = (dir, script, id = '1_test') => {
  mkdirSync(join(dir, 'habbo-air'), { recursive: true });
  mkdirSync(join(dir, 'generated'), { recursive: true });
  writeFileSync(join(dir, 'habbo-air', 'HabboAirLauncher.app.js'), script);
  writeFileSync(
    join(dir, 'habbo-air', 'index.html'),
    '<script type="module" src="./HabboAirLauncher.app.js"></script>',
  );
  writeFileSync(join(dir, 'release-manifest.json'), JSON.stringify({ releaseId: id }));
  writeFileSync(
    join(dir, 'generated', 'habbo-texts.hab'),
    writeHab({
      meta: { format: 'hab', version: 1, name: 'Texts', manifest: '<m/>' },
      entries: [
        { name: 'hello_txt', mimeType: 'text/plain', data: Buffer.from('hello\n') },
        { name: 'dot_png', mimeType: 'image/png', data: Buffer.from([1, 2, 3]), params: { offset: '1,2' } },
      ],
    }),
  );
  return dir;
};
export const run = (script) => {
  const context = vm.createContext({});
  vm.runInContext(script.replace(/^export.*$/gm, ''), context);
  return context.result;
};
export const NAMES = {
  release: '1_test',
  classes: { A: { name: 'Counter', dir: 'game/util' }, B: { name: 'Runner' } },
  members: { _r00000000000001: 'tally', _r00000000000002: 'bump' },
};

// The same bundle as another build has it.
export const NEW = {
  A: 'q',
  B: 'z',
  id1: '_iaaaaaaaaaaaaa1',
  id2: '_iaaaaaaaaaaaaa2',
  count: '_rbbbbbbbbbbbbb1',
  bump: '_rbbbbbbbbbbbbb2',
  base: '_rbbbbbbbbbbbbb3',
};
