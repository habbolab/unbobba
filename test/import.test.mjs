import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pack, sameBundle, unpack } from '../lib/assets.mjs';
import { assemble } from '../lib/compile.mjs';
import { ORDER, privateNames } from '../lib/import.mjs';
import { joinNumbers, splitNumbers } from '../lib/messages.mjs';
import { rewrite } from '../lib/names.mjs';
import { importRelease, verifyTree } from '../lib/release.mjs';
import { sameProgram } from '../lib/verify.mjs';
import { NAMES, bundle, release, run, scratch } from './helpers.mjs';

test('a release imports into readable files and compiles back to the same program', async (t) => {
  const dir = scratch(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const report = await importRelease({ release: vendor, names: NAMES, out: join(dir, 'tree') });
  assert.equal(report.named, 2);
  const code = join(dir, 'tree', 'code');
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), [
    'lib/runtime.js',
    'game/util/Counter.js',
    'unsorted/Runner.js',
  ]);
  const counter = readFileSync(join(code, 'game/util/Counter.js'), 'utf8');
  assert.match(counter, /var Counter = class \{/);
  assert.match(counter, /tally = 1;/);
  assert.match(counter, /return e \? \(this\.tally\+\+, true\) : false;/, '!0 and !1 read as true and false');
  const runner = readFileSync(join(code, 'unsorted/Runner.js'), 'utf8');
  assert.match(runner, /var Runner = class Runner extends Counter \{/);
  assert.match(
    runner,
    /this\.bump\(true\);\n\s+return Runner\._r00000000000003 \+ this\.tally;/,
    'a comma chain reads as statements; an unnamed member keeps its hash',
  );
  assert.deepEqual(verifyTree({ release: vendor, names: NAMES, tree: join(dir, 'tree') }), []);
  const script = assemble(code, NAMES);
  assert.equal(run(script), run(bundle()));
});

test('the proof fails when a file changes what the program does', async (t) => {
  const dir = scratch(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  await importRelease({ release: vendor, names: NAMES, out: join(dir, 'tree') });
  const file = join(dir, 'tree', 'code', 'game/util/Counter.js');
  writeFileSync(file, readFileSync(file, 'utf8').replace('tally = 1;', 'tally = 2;'));
  assert.equal(verifyTree({ release: vendor, names: NAMES, tree: join(dir, 'tree') }).length, 1);
  assert.equal(sameProgram('var a=1;let b=a+1;', 'var x = 1;\nlet y = x + 1;'), null);
  assert.notEqual(sameProgram('var a=1;let b=a+1;', 'var x = 1;\nlet y = x + 2;'), null);
});

test('the comparison puts the vendor names back', (t) => {
  const code = join(scratch(t), 'code');
  mkdirSync(join(code, 'openclient'), { recursive: true });
  writeFileSync(join(code, ORDER), 'openclient/own.js\n');
  writeFileSync(join(code, 'openclient', 'own.js'), 'globalThis.result = (o) => o.count + o.other;\n');
  const names = { members: { _r00000000000001: 'count' } };
  assert.match(assemble(code, names), /o\._r00000000000001 \+ o\.other/);
});

test('renames go by position: members, name strings and variables, never a text or a local of the same name', () => {
  const members = new Map([['count', '_rX']]);
  const out = rewrite(
    'let count = a.count; f(g, "count"); h("count"); ({ count }); ({ count: 1 }); "count" in a; x["count"];',
    { members, strings: members },
  );
  assert.equal(
    out,
    'let count = a._rX; f(g, "_rX"); h("count"); ({ _rX: count }); ({ _rX: 1 }); "_rX" in a; x["count"];',
  );
  assert.equal(
    rewrite('new Old(Old.x, { Old });', { variables: new Map([['Old', 'New']]) }),
    'new New(New.x, { Old: New });',
  );
});

test('an asset bundle unpacks into files and packs back with the same content', (t) => {
  const dir = scratch(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const buffer = readFileSync(join(vendor, 'generated', 'habbo-texts.hab'));
  unpack(buffer, join(dir, 'texts'));
  assert.equal(readFileSync(join(dir, 'texts', 'hello.txt'), 'utf8'), 'hello\n');
  assert.equal(readFileSync(join(dir, 'texts', 'manifest.xml'), 'utf8'), '<m/>');
  assert.ok(existsSync(join(dir, 'texts', 'dot.png')));
  assert.equal(sameBundle(buffer, join(dir, 'texts')), null);
  assert.deepEqual(pack(join(dir, 'texts')), buffer);
  writeFileSync(join(dir, 'texts', 'hello.txt'), 'changed\n');
  assert.equal(sameBundle(buffer, join(dir, 'texts')), 'entry hello_txt');
});

test('a program the bundle carries as text gets a readable file of its own and compiles back to the same program', async (t) => {
  const dir = scratch(t);
  const worklet =
    'var q=Object.defineProperty;var o=(r,a)=>q(r,"name",{value:a,configurable:!0});var h=class{static{o(this,"_i00000000000007")}_r00000000000001=1;run(a){return a?(this._r00000000000001++,!0):!1}};registerProcessor("x",h);';
  const vendor = release(
    join(dir, 'vendor'),
    bundle({ extra: '' }).replace(
      /globalThis\.result=([^;]*);/,
      (_, value) => `var w=\`${worklet}\`;globalThis.result=${value};globalThis.worklet=w;`,
    ),
  );
  const names = { ...NAMES, ids: { _i00000000000007: 'Mixer' } };
  const tree = join(dir, 'tree');
  await importRelease({ release: vendor, names, out: tree });
  const files = readFileSync(join(tree, 'code', ORDER), 'utf8')
    .trim()
    .split('\n');
  const holder = files.find((f) => readFileSync(join(tree, 'code', f), 'utf8').includes('__OC_PROGRAM__'));
  const program = readFileSync(join(tree, 'code', holder.replace(/\.js$/, '.worklet.js')), 'utf8');
  assert.match(program, /var Mixer = class \{/);
  assert.match(program, /__name\(this, "Mixer"\);/);
  assert.match(program, /this\.tally\+\+/, 'a member takes its name inside the program too');
  assert.deepEqual(verifyTree({ release: vendor, names, tree }), []);
  const built = assemble(join(tree, 'code'), names);
  assert.match(built, /registerProcessor\("x",/);
});

test('message numbers live in a file of their own and come back in the program', async () => {
  const table = Array.from({ length: 60 }, (_, i) => `this.events[${100 + i}] = Event${i};`).join('\n');
  const { text, ids } = splitNumbers(`${table}\nthis.composers[7] = Ping;\nthis.composers[8] = Ping;`);
  assert.match(text, /this\.events\[messageIds\.events\.Event3\] = Event3;/);
  assert.deepEqual(ids.composers, { Ping: 7 }, 'a second number of one class stays in the table');
  assert.equal(
    joinNumbers(text, () => ids),
    `${table}\nthis.composers[7] = Ping;\nthis.composers[8] = Ping;`,
  );
  assert.equal(splitNumbers('this.events[1] = One;'), null);
  assert.throws(() => joinNumbers('messageIds.events.Gone', () => ids), /no number for events\.Gone/);
});

test('the names file renames the private members of a class', async () => {
  assert.equal(
    privateNames('class C { #e = 1; f() { return this.#e + this.#t; } }', { e: 'socket' }),
    'class C { #socket = 1; f() { return this.#socket + this.#t; } }',
  );
});
