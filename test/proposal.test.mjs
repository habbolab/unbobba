// Proposed names beyond classes: a chunk's function gets a name and a folder, and a placeholder name yields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORDER, readBundle } from '../lib/import.mjs';
import { takenNames } from '../lib/names.mjs';
import { mergeProposal, packageDir } from '../lib/propose.mjs';
import { importRelease, verifyTree } from '../lib/release.mjs';
import { applyProposal } from '../lib/tree.mjs';

const SCRIPT = 'var o=Object.defineProperty;var n=(a,e)=>o(a,"name",{value:e,configurable:!0});var H=(a,e)=>()=>(a&&(e=a(a=0)),e);'
  + 'var U=(a,e)=>()=>(e||a((e={exports:{}}).exports,e),e.exports);'
  + 'var A=class{static{n(this,"_i00000000000001")}_r00000000000001=1};'
  + 'var q=7;function f(a){return a+q}n(f,"_i00000000000009");'
  + 'globalThis.result=f(new A()._r00000000000001);\n/*! licence text */\n';

const scratch = (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'names-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'vendor', 'habbo-air'), { recursive: true });
  writeFileSync(join(dir, 'vendor', 'habbo-air', 'HabboAirLauncher.app.js'), SCRIPT);
  writeFileSync(join(dir, 'vendor', 'habbo-air', 'index.html'), '<script type="module" src="./HabboAirLauncher.app.js"></script>');
  writeFileSync(join(dir, 'vendor', 'release-manifest.json'), JSON.stringify({ releaseId: '1_test' }));
  return dir;
};

test('a function of a chunk takes a proposed name, and its package names the folder of the chunk file', async (t) => {
  const dir = scratch(t);
  const [vendor, tree, namesFile] = [join(dir, 'vendor'), join(dir, 'tree'), join(dir, 'names.json')];
  const before = { release: '1_test', classes: {}, members: {} };
  writeFileSync(namesFile, JSON.stringify(before));
  await importRelease({ release: vendor, names: before, out: tree });
  const code = join(tree, 'code');
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), ['lib/runtime.js', 'unsorted/_i00000000000001.js', 'unsorted/_i00000000000009.js']);
  const proposal = { classes: { A: { name: 'Counter', package: 'com.sulake.habbo.util' }, f: { name: 'addOffset', package: 'runtime.math' } } };
  const report = await applyProposal({ tree, namesFile, proposal, release: vendor });
  assert.equal(report.moved, 2);
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), ['lib/runtime.js', 'game/util/Counter.js', 'other/runtime/math/addOffset.js']);
  const chunk = readFileSync(join(code, 'other/runtime/math/addOffset.js'), 'utf8');
  assert.match(chunk, /function addOffset\(a\) \{/);
  assert.match(chunk, /__name\(addOffset, "addOffset"\);/, 'the id the function registers shows its name');
  assert.match(chunk, /addOffset\(new Counter\(\)/, 'a use takes the new names too');
  assert.equal(existsSync(join(code, 'unsorted/_i00000000000009.js')), false);
  const names = JSON.parse(readFileSync(namesFile, 'utf8'));
  assert.deepEqual(names.classes.f, { name: 'addOffset', dir: 'other/runtime/math' });
  assert.equal(names.ids._i00000000000009, 'addOffset');
  await importRelease({ release: vendor, names, out: join(dir, 'again') });
  assert.equal(readFileSync(join(dir, 'again', 'code', 'other/runtime/math/addOffset.js'), 'utf8'), chunk, 'a fresh import with the names gives the same file');
  assert.deepEqual(verifyTree({ release: vendor, names, tree }), []);
});

test('a placeholder name yields to a proposed one, a settled name stays, and the lib package is the lib folder', () => {
  const bundle = readBundle(SCRIPT);
  const taken = takenNames(SCRIPT, bundle.ast);
  const placeholder = { release: '1_test', classes: { A: { name: 'UnknownHabboUtil1' } }, members: {} };
  assert.deepEqual(mergeProposal(placeholder, { classes: { A: { name: 'Counter', package: 'com.sulake.habbo.util' } } }, bundle, taken).names.classes.A, { name: 'Counter', dir: 'game/util' });
  const settled = { release: '1_test', classes: { A: { name: 'Tally' } }, members: {} };
  assert.deepEqual(mergeProposal(settled, { classes: { A: { name: 'Counter', package: 'lib.math' } } }, bundle, taken).names.classes.A, { name: 'Tally', dir: 'lib/math' });
  assert.equal(packageDir('lib'), 'lib');
  assert.deepEqual(mergeProposal({ release: '1_test', classes: {}, members: {} }, { classes: { f: { name: 'addOffset', dir: 'other/runtime/util' } } }, bundle, taken).names.classes.f, { name: 'addOffset', dir: 'other/runtime/util' });
  assert.equal(mergeProposal(settled, { classes: { nowhere: { name: 'Lost' } } }, bundle, taken).addedClasses, 0);
});
