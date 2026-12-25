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
import { assemble } from '../lib/compile.mjs';
import { NAMES, bundle, release, run, scratch as temporary } from './helpers.mjs';

const SCRIPT =
  'var o=Object.defineProperty;var n=(a,e)=>o(a,"name",{value:e,configurable:!0});var H=(a,e)=>()=>(a&&(e=a(a=0)),e);' +
  'var U=(a,e)=>()=>(e||a((e={exports:{}}).exports,e),e.exports);' +
  'var A=class{static{n(this,"_i00000000000001")}_r00000000000001=1};' +
  'var q=7;function f(a){return a+q}n(f,"_i00000000000009");' +
  'globalThis.result=f(new A()._r00000000000001);\n/*! licence text */\n';

const scratch = (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'names-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'vendor', 'habbo-air'), { recursive: true });
  writeFileSync(join(dir, 'vendor', 'habbo-air', 'HabboAirLauncher.app.js'), SCRIPT);
  writeFileSync(
    join(dir, 'vendor', 'habbo-air', 'index.html'),
    '<script type="module" src="./HabboAirLauncher.app.js"></script>',
  );
  writeFileSync(join(dir, 'vendor', 'release-manifest.json'), JSON.stringify({ releaseId: '1_test' }));
  return dir;
};

test('a function of a chunk takes a proposed name, and its package names the folder of the chunk file', async (t) => {
  const dir = scratch(t);
  const [vendor, tree] = [join(dir, 'vendor'), join(dir, 'tree')];
  const before = { release: '1_test', classes: {}, members: {} };
  await importRelease({ release: vendor, names: before, out: tree });
  const code = join(tree, 'code');
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), [
    'lib/runtime.js',
    'unsorted/_i00000000000001.js',
    'unsorted/_i00000000000009.js',
  ]);
  const proposal = {
    classes: {
      A: { name: 'Counter', package: 'com.sulake.habbo.util' },
      f: { name: 'addOffset', package: 'runtime.math' },
    },
  };
  const report = await applyProposal({ tree, names: before, proposal, release: vendor });
  assert.equal(report.moved, 2);
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), [
    'lib/runtime.js',
    'game/util/Counter.js',
    'other/runtime/math/addOffset.js',
  ]);
  const chunk = readFileSync(join(code, 'other/runtime/math/addOffset.js'), 'utf8');
  assert.match(chunk, /function addOffset\(a\) \{/);
  assert.match(chunk, /__name\(addOffset, "addOffset"\);/, 'the id the function registers shows its name');
  assert.match(chunk, /addOffset\(new Counter\(\)/, 'a use takes the new names too');
  assert.equal(existsSync(join(code, 'unsorted/_i00000000000009.js')), false);
  const { names } = report;
  assert.deepEqual(names.classes.f, { name: 'addOffset', dir: 'other/runtime/math' });
  assert.equal(names.ids._i00000000000009, 'addOffset');
  await importRelease({ release: vendor, names, out: join(dir, 'again') });
  assert.equal(
    readFileSync(join(dir, 'again', 'code', 'other/runtime/math/addOffset.js'), 'utf8'),
    chunk,
    'a fresh import with the names gives the same file',
  );
  assert.deepEqual(verifyTree({ release: vendor, names, tree }), []);
});

test('a placeholder name yields to a proposed one, a settled name stays, and the lib package is the lib folder', () => {
  const bundle = readBundle(SCRIPT);
  const taken = takenNames(SCRIPT, bundle.ast);
  const placeholder = { release: '1_test', classes: { A: { name: 'UnknownHabboUtil1' } }, members: {} };
  assert.deepEqual(
    mergeProposal(placeholder, { classes: { A: { name: 'Counter', package: 'com.sulake.habbo.util' } } }, bundle, taken)
      .names.classes.A,
    { name: 'Counter', dir: 'game/util' },
  );
  const settled = { release: '1_test', classes: { A: { name: 'Tally' } }, members: {} };
  assert.deepEqual(
    mergeProposal(settled, { classes: { A: { name: 'Counter', package: 'lib.math' } } }, bundle, taken).names.classes.A,
    { name: 'Tally', dir: 'lib/math' },
  );
  assert.equal(packageDir('lib'), 'lib');
  assert.deepEqual(
    mergeProposal(
      { release: '1_test', classes: {}, members: {} },
      { classes: { f: { name: 'addOffset', dir: 'other/runtime/util' } } },
      bundle,
      taken,
    ).names.classes.f,
    { name: 'addOffset', dir: 'other/runtime/util' },
  );
  assert.deepEqual(mergeProposal(settled, { classes: { nowhere: { name: 'Lost' } } }, bundle, taken).skipped, [
    'class nowhere: not in this release',
  ]);
});

test('new names are taken into a tree that already has changes', async (t) => {
  const dir = temporary(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const tree = join(dir, 'tree');
  await importRelease({ release: vendor, names: NAMES, out: tree });
  const runner = join(tree, 'code', 'unsorted/Runner.js');
  writeFileSync(
    runner,
    readFileSync(runner, 'utf8').replace(
      'this.bump(true);',
      'this.bump(true);\n    // patch 001-twice\n    this.bump(true);\n    // end patch 001-twice',
    ),
  );
  const report = await applyProposal({
    tree,
    names: NAMES,
    release: vendor,
    proposal: {
      classes: { B: { name: 'Game', package: 'com.sulake.habbo.game' } },
      members: { _r00000000000003: 'BASE' },
    },
  });
  assert.equal(report.members, 1);
  const { names } = report;
  assert.equal(names.classes.B.name, 'Runner', 'a settled name stays');
  assert.equal(names.classes.B.dir, 'game/game', 'a class without a folder takes the proposed one');
  const moved = readFileSync(join(tree, 'code', 'game/game/Runner.js'), 'utf8');
  assert.match(moved, /Runner\.BASE \+ this\.tally/);
  assert.match(moved, /\/\/ patch 001-twice\n\s+this\.bump\(true\);/);
  assert.equal(run(assemble(join(tree, 'code'), names)), 8);
});

test('a proposal that does not fit changes nothing', async (t) => {
  const dir = temporary(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const tree = join(dir, 'tree');
  await importRelease({ release: vendor, names: NAMES, out: tree });
  const file = join(tree, 'code', 'unsorted/Runner.js');
  const before = readFileSync(file, 'utf8');
  const proposal = { members: { _r00000000000003: 'BASE' }, privates: { Nowhere: { e: 'x' } } };
  await assert.rejects(applyProposal({ tree, names: NAMES, release: vendor, proposal }), /no class Nowhere/);
  assert.equal(readFileSync(file, 'utf8'), before);
  await assert.rejects(
    applyProposal({ tree, names: NAMES, release: vendor, proposal: { members: { _r1: 'a', _r2: 'a' } } }),
    /both proposed as a/,
  );
});
