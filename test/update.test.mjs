import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assemble } from '../lib/compile.mjs';
import { ORDER } from '../lib/import.mjs';
import { applyStored } from '../lib/locals.mjs';
import { settlePatchEdges } from '../lib/merge.mjs';
import { importRelease } from '../lib/release.mjs';
import { update } from '../lib/update.mjs';
import { NAMES, NEW, bundle, release, run, scratch } from './helpers.mjs';

test('an update carries every name to the new build and merges the vendor changes with ours', async (t) => {
  const dir = scratch(t);
  const before = release(join(dir, 'old'), bundle());
  const after = release(
    join(dir, 'new'),
    bundle({
      A: 'q',
      B: 'z',
      id1: '_iaaaaaaaaaaaaa1',
      id2: '_iaaaaaaaaaaaaa2',
      count: '_rbbbbbbbbbbbbb1',
      bump: '_rbbbbbbbbbbbbb2',
      base: '_rbbbbbbbbbbbbb3',
      extra: 'reset(){this._rbbbbbbbbbbbbb1=0}',
    }),
    '2_test',
  );
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const runner = join(tree, 'code', 'unsorted/Runner.js');
  writeFileSync(
    runner,
    readFileSync(runner, 'utf8').replace(
      'this.bump(true);',
      'this.bump(true);\n    // patch 001-twice\n    this.bump(true);\n    // end patch 001-twice',
    ),
  );
  mkdirSync(join(tree, 'code', 'openclient'));
  writeFileSync(join(tree, 'code', 'openclient', 'own.js'), 'globalThis.own = 1;\n');
  writeFileSync(
    join(tree, 'code', ORDER),
    readFileSync(join(tree, 'code', ORDER), 'utf8').replace(
      'unsorted/Runner.js',
      'openclient/own.js\nunsorted/Runner.js',
    ),
  );
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work') });
  assert.deepEqual(result.report.conflicts, []);
  assert.equal(result.names.classes.q.name, 'Counter');
  assert.equal(result.names.members._rbbbbbbbbbbbbb1, 'tally');
  assert.equal(
    result.names.members._rbbbbbbbbbbbbb3,
    '_r00000000000003',
    'a member without a name keeps the token the tree already uses',
  );
  assert.match(
    readFileSync(join(tree, 'code', 'game/util/Counter.js'), 'utf8'),
    /reset\(\) \{\n\s+this\.tally = 0;/,
    'the vendor change arrives under our names',
  );
  assert.match(readFileSync(runner, 'utf8'), /\/\/ patch 001-twice/, 'our change stays');
  assert.deepEqual(
    readFileSync(join(tree, 'code', ORDER), 'utf8')
      .trim()
      .split('\n'),
    ['lib/runtime.js', 'game/util/Counter.js', 'openclient/own.js', 'unsorted/Runner.js'],
  );
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8, 'one more bump than the vendor program');
  assert.match(
    readFileSync(runner, 'utf8'),
    /static _r00000000000003 = 5/,
    'a member without a name keeps what the source calls it',
  );
});

test('locals the tree calls otherwise than the import do not make a conflict', async (t) => {
  const dir = scratch(t);
  const extra = 'one(e){return e+1}two(e){return e+2}three(e){return e+3}four(e){return e+4}';
  const before = release(join(dir, 'old'), bundle({ extra }));
  const after = release(join(dir, 'new'), bundle({ ...NEW, extra }).replace('++', '+=2'), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const counter = join(tree, 'code', 'game/util/Counter.js');
  const drifted = readFileSync(counter, 'utf8')
    .replace(/\be\b/g, 't')
    .replace(
      /(four\(t\) \{\n\s+return t \+ 4;\n\s+\})/,
      '$1\n  // patch 002-five\n  five(t) {\n    return t + 5;\n  }\n  // end patch 002-five',
    );
  assert.match(drifted, /patch 002-five/);
  writeFileSync(counter, drifted);
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work') });
  assert.deepEqual(result.report.conflicts, []);
  const merged = readFileSync(counter, 'utf8');
  assert.match(merged, /this\.tally \+= 2/, 'the vendor change arrives');
  assert.match(merged, /five\(t\) \{\n\s+return t \+ 5;/, 'our change stays');
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8);
});

test('local names are taken off for the merge and put back by their key after it', async (t) => {
  const dir = scratch(t);
  const extra = 'one(e){return e+1}two(e){return e+2}three(e){return e+3}four(e){return e+4}';
  const before = release(join(dir, 'old'), bundle({ extra }));
  const after = release(join(dir, 'new'), bundle({ ...NEW, extra }).replace('++', '+=2'), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const counter = join(tree, 'code', 'game/util/Counter.js');
  const locals = { 'game/util/Counter.js': { 'Counter.one': { '0:e': 'amount' }, 'Counter.bump': { '0:e': 'step' } } };
  const named = await applyStored(readFileSync(counter, 'utf8'), locals['game/util/Counter.js']);
  assert.equal(named.renamed, 2);
  writeFileSync(counter, named.text);
  assert.equal(
    (await applyStored(named.text, locals['game/util/Counter.js'])).text,
    named.text,
    'applying again changes nothing',
  );
  const result = await update({
    tree,
    names: { ...NAMES, locals },
    oldRelease: before,
    newRelease: after,
    work: join(dir, 'work'),
  });
  assert.deepEqual(result.report.conflicts, []);
  const merged = readFileSync(counter, 'utf8');
  assert.match(merged, /this\.tally \+= 2/);
  assert.match(merged, /one\(amount\) \{\n\s+return amount \+ 1;/);
  assert.match(merged, /bump\(step\)/);
  assert.deepEqual(result.names.locals, locals);
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8);
});

test('a conflict that is only a patch next to changed vendor lines settles itself', async () => {
  const hunk = (ours) =>
    `a\n<<<<<<< ours\n${ours}||||||| old release\nx1\nx2\n=======\ny1\ny2\n>>>>>>> new release\nb\n`;
  const patch = (id) => `// patch ${id}\np\n// end patch ${id}\n`;
  assert.deepEqual(settlePatchEdges(hunk(`x1\nx2\n${patch('001-a')}`)), {
    text: `a\ny1\ny2\n${patch('001-a')}b\n`,
    settled: 1,
  });
  assert.equal(
    settlePatchEdges(hunk(`${patch('001-a')}x1\nx2\n${patch('002-b')}`)).text,
    `a\n${patch('001-a')}y1\ny2\n${patch('002-b')}b\n`,
  );
  assert.equal(
    settlePatchEdges(hunk(`x1\n${patch('001-a')}x2\n`)).settled,
    0,
    'a patch inside the changed lines stays a conflict',
  );
  assert.equal(
    settlePatchEdges(hunk(`x1\nx3\n${patch('001-a')}`)).settled,
    0,
    'a change here outside a patch stays a conflict',
  );
});

test('names carried through releases in between keep none of their hashes', async (t) => {
  const dir = scratch(t);
  const added = (script, id, member) =>
    script.replace('globalThis.result', `var C=class{static{n(this,"${id}")}${member}=2};globalThis.result`);
  const before = release(join(dir, 'old'), bundle());
  const middle = release(
    join(dir, 'mid'),
    added(
      bundle({
        A: 'j',
        B: 'k',
        id1: '_iccccccccccccc1',
        id2: '_iccccccccccccc2',
        count: '_rccccccccccccc1',
        bump: '_rccccccccccccc2',
        base: '_rccccccccccccc3',
      }),
      '_iccccccccccccc4',
      '_rccccccccccccc4',
    ),
    '2_test',
  );
  const after = release(join(dir, 'new'), added(bundle(NEW), '_iaaaaaaaaaaaaa4', '_rbbbbbbbbbbbbb4'), '3_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const result = await update({
    tree,
    names: NAMES,
    oldRelease: before,
    newRelease: after,
    work: join(dir, 'work'),
    via: [middle],
  });
  assert.equal(result.names.classes.q.name, 'Counter');
  assert.equal(result.names.members._rbbbbbbbbbbbbb1, 'tally');
  const written = JSON.stringify(result.names);
  assert.equal(/_[ri]c{13}\d/.test(written), false, 'nothing of the release in between');
  assert.equal(
    result.names.bindings.C ?? result.names.classes.C,
    undefined,
    'a class new in between stays without a name',
  );
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 7);
});

test('a class the new release only moved keeps its name', async (t) => {
  const dir = scratch(t);
  const mover = (name, id) => `var ${name}=class{static{n(this,"${id}")}static size=3;grow(e){return e*3}};`;
  const before = release(join(dir, 'old'), bundle().replace('var B=', `${mover('D', '_i00000000000004')}var B=`));
  const after = release(
    join(dir, 'new'),
    bundle(NEW).replace('var q=', `${mover('w', '_iaaaaaaaaaaaaa4')}var q=`),
    '2_test',
  );
  const names = { ...NAMES, classes: { ...NAMES.classes, D: { name: 'Mover', dir: 'game/util' } } };
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names, out: tree });
  const result = await update({ tree, names, oldRelease: before, newRelease: after, work: join(dir, 'work') });
  assert.equal(result.report.units.removed, 0);
  assert.equal(result.names.classes.w.name, 'Mover');
  assert.match(readFileSync(join(tree, 'code', 'game/util/Mover.js'), 'utf8'), /var Mover = class \{/);
  assert.equal(
    readFileSync(join(tree, 'code', ORDER), 'utf8')
      .trim()
      .split('\n')
      .filter((f) => f.includes('Mover')).length,
    1,
  );
});

test('the name of a private field goes to one field of the new build', async (t) => {
  const dir = scratch(t);
  const before = release(join(dir, 'old'), bundle({ extra: '#e=2;peek(){return this.#e}' }));
  const after = release(join(dir, 'new'), bundle({ extra: '#t=1;#r=2;peek(){return this.#r}' }), '2_test');
  const names = { ...NAMES, privates: { A: { e: 'socket' } } };
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names, out: tree });
  const result = await update({ tree, names, oldRelease: before, newRelease: after, work: join(dir, 'work') });
  assert.deepEqual(result.names.privates, { A: { r: 'socket' } });
  assert.match(readFileSync(join(tree, 'code', 'game/util/Counter.js'), 'utf8'), /#t = 1;\n\s+#socket = 2;/);
});

test('a file whose local names do not come off is a conflict, not a crash', async (t) => {
  const dir = scratch(t);
  const before = release(join(dir, 'old'), bundle());
  const after = release(join(dir, 'new'), bundle().replace('++', '+=2'), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const file = join(tree, 'code', 'game/util/Counter.js');
  const locals = { 'game/util/Counter.js': { 'Counter.bump': { '0:e': 'step' } } };
  const { text } = await applyStored(readFileSync(file, 'utf8'), locals['game/util/Counter.js']);
  writeFileSync(
    file,
    text.replace('return step', '// patch 001-a\n    let e = 1;\n    // end patch 001-a\n    return step && e'),
  );
  const result = await update({
    tree,
    names: { ...NAMES, locals },
    oldRelease: before,
    newRelease: after,
    work: join(dir, 'work'),
  });
  assert.match(result.report.conflicts.join(), /Counter\.js: not merged, for its local names do not come off/);
});

test('a class name the new release uses itself is a conflict, not a crash', async (t) => {
  const dir = scratch(t);
  const before = release(join(dir, 'old'), bundle());
  const after = release(join(dir, 'new'), bundle({ ...NEW, extra: 'of(Counter){return Counter}' }), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work') });
  assert.match(result.report.conflicts[0], /Counter is a name of the new release itself/);
  assert.equal(result.names.classes.q, undefined);
});
