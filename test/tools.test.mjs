// The source system on a small made-up bundle: import, names, compile, the proof, patches' marks, and an update.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { writeHab } from '../lib/hab.mjs';
import { alignUnits, likeness, shapeOf, tokenize } from '../lib/align.mjs';
import { pack, sameBundle, unpack } from '../lib/assets.mjs';
import { assemble } from '../lib/compile.mjs';
import { walk } from '../lib/files.mjs';
import { ORDER } from '../lib/import.mjs';
import { rewrite } from '../lib/names.mjs';
import { importRelease, verifyTree } from '../lib/release.mjs';
import { applyProposal } from '../lib/tree.mjs';
import { update } from '../lib/update.mjs';
import { sameProgram } from '../lib/verify.mjs';

const HELPERS = 'var o=Object.defineProperty;var n=(a,e)=>o(a,"name",{value:e,configurable:!0});var H=(a,e)=>()=>(a&&(e=a(a=0)),e);'
  + 'var U=(a,e)=>()=>(e||a((e={exports:{}}).exports,e),e.exports);';
const bundle = ({ A = 'A', B = 'B', id1 = '_i00000000000001', id2 = '_i00000000000002', count = '_r00000000000001', bump = '_r00000000000002', base = '_r00000000000003', extra = '' } = {}) =>
  `${HELPERS}var ${A}=class{static{n(this,"${id1}")}${count}=1;${bump}(e){return e?(this.${count}++,!0):!1}${extra}};`
  + `var ${B}=class a extends ${A}{static{n(this,"${id2}")}static ${base}=5;run(){return this.${bump}(!0),a.${base}+this.${count}}};`
  + `globalThis.result=new ${B}().run();\n/*! licence text */\n`;

const scratch = (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'src-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const release = (dir, script, id = '1_test') => {
  mkdirSync(join(dir, 'habbo-air'), { recursive: true });
  mkdirSync(join(dir, 'generated'), { recursive: true });
  writeFileSync(join(dir, 'habbo-air', 'HabboAirLauncher.app.js'), script);
  writeFileSync(join(dir, 'habbo-air', 'index.html'), '<script type="module" src="./HabboAirLauncher.app.js"></script>');
  writeFileSync(join(dir, 'release-manifest.json'), JSON.stringify({ releaseId: id }));
  writeFileSync(join(dir, 'generated', 'habbo-texts.hab'), writeHab({ meta: { format: 'hab', version: 1, name: 'Texts', manifest: '<m/>' },
    entries: [{ name: 'hello_txt', mimeType: 'text/plain', data: Buffer.from('hello\n') }, { name: 'dot_png', mimeType: 'image/png', data: Buffer.from([1, 2, 3]), params: { offset: '1,2' } }] }));
  return dir;
};
const run = (script) => {
  const context = vm.createContext({});
  vm.runInContext(script.replace(/^export.*$/gm, ''), context);
  return context.result;
};
const NAMES = { release: '1_test', classes: { A: { name: 'Counter', dir: 'game/util' }, B: { name: 'Runner' } }, members: { _r00000000000001: 'tally', _r00000000000002: 'bump' } };

test('a release imports into readable files and compiles back to the same program', async (t) => {
  const dir = scratch(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const report = await importRelease({ release: vendor, names: NAMES, out: join(dir, 'tree') });
  assert.equal(report.named, 2);
  const code = join(dir, 'tree', 'code');
  assert.deepEqual(readFileSync(join(code, ORDER), 'utf8').trim().split('\n'), ['lib/runtime.js', 'game/util/Counter.js', 'unsorted/Runner.js']);
  const counter = readFileSync(join(code, 'game/util/Counter.js'), 'utf8');
  assert.match(counter, /var Counter = class \{/);
  assert.match(counter, /tally = 1;/);
  assert.match(counter, /return e \? \(this\.tally\+\+, true\) : false;/, '!0 and !1 read as true and false');
  const runner = readFileSync(join(code, 'unsorted/Runner.js'), 'utf8');
  assert.match(runner, /var Runner = class Runner extends Counter \{/);
  assert.match(runner, /this\.bump\(true\);\n\s+return Runner\._r00000000000003 \+ this\.tally;/, 'a comma chain reads as statements; an unnamed member keeps its hash');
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
  const out = rewrite('let count = a.count; f(g, "count"); h("count"); ({ count }); ({ count: 1 }); "count" in a; x["count"];', { members, strings: members });
  assert.equal(out, 'let count = a._rX; f(g, "_rX"); h("count"); ({ _rX: count }); ({ _rX: 1 }); "_rX" in a; x["count"];');
  assert.equal(rewrite('new Old(Old.x, { Old });', { variables: new Map([['Old', 'New']]) }), 'new New(New.x, { Old: New });');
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

test('new names are taken into a tree that already has changes', async (t) => {
  const dir = scratch(t);
  const vendor = release(join(dir, 'vendor'), bundle());
  const tree = join(dir, 'tree');
  const namesFile = join(dir, 'names.json');
  writeFileSync(namesFile, JSON.stringify(NAMES));
  await importRelease({ release: vendor, names: NAMES, out: tree });
  const runner = join(tree, 'code', 'unsorted/Runner.js');
  writeFileSync(runner, readFileSync(runner, 'utf8').replace('this.bump(true);', 'this.bump(true);\n    // patch 001-twice\n    this.bump(true);\n    // end patch 001-twice'));
  const report = await applyProposal({ tree, namesFile, release: vendor, proposal: { classes: { B: { name: 'Game', package: 'com.sulake.habbo.game' } }, members: { _r00000000000003: 'BASE' } } });
  assert.equal(report.members, 1);
  const names = JSON.parse(readFileSync(namesFile, 'utf8'));
  assert.equal(names.classes.B.name, 'Runner', 'a settled name stays');
  assert.equal(names.classes.B.dir, 'game/game', 'a class without a folder takes the proposed one');
  const moved = readFileSync(join(tree, 'code', 'game/game/Runner.js'), 'utf8');
  assert.match(moved, /Runner\.BASE \+ this\.tally/);
  assert.match(moved, /\/\/ patch 001-twice\n\s+this\.bump\(true\);/);
  assert.equal(run(assemble(join(tree, 'code'), names)), 8);
});

test('an update carries every name to the new build and merges the vendor changes with ours', async (t) => {
  const dir = scratch(t);
  const before = release(join(dir, 'old'), bundle());
  const after = release(join(dir, 'new'), bundle({ A: 'q', B: 'z', id1: '_iaaaaaaaaaaaaa1', id2: '_iaaaaaaaaaaaaa2', count: '_rbbbbbbbbbbbbb1', bump: '_rbbbbbbbbbbbbb2', base: '_rbbbbbbbbbbbbb3',
    extra: 'reset(){this._rbbbbbbbbbbbbb1=0}' }), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const runner = join(tree, 'code', 'unsorted/Runner.js');
  writeFileSync(runner, readFileSync(runner, 'utf8').replace('this.bump(true);', 'this.bump(true);\n    // patch 001-twice\n    this.bump(true);\n    // end patch 001-twice'));
  mkdirSync(join(tree, 'code', 'openclient'));
  writeFileSync(join(tree, 'code', 'openclient', 'own.js'), 'globalThis.own = 1;\n');
  writeFileSync(join(tree, 'code', ORDER), readFileSync(join(tree, 'code', ORDER), 'utf8').replace('unsorted/Runner.js', 'openclient/own.js\nunsorted/Runner.js'));
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work'), releaseId: '2_test' });
  assert.deepEqual(result.report.conflicts, []);
  assert.equal(result.names.classes.q.name, 'Counter');
  assert.equal(result.names.members._rbbbbbbbbbbbbb1, 'tally');
  assert.equal(result.names.members._rbbbbbbbbbbbbb3, '_r00000000000003', 'a member without a name keeps the token the tree already uses');
  assert.match(readFileSync(join(tree, 'code', 'game/util/Counter.js'), 'utf8'), /reset\(\) \{\n\s+this\.tally = 0;/, 'the vendor change arrives under our names');
  assert.match(readFileSync(runner, 'utf8'), /\/\/ patch 001-twice/, 'our change stays');
  assert.deepEqual(readFileSync(join(tree, 'code', ORDER), 'utf8').trim().split('\n'), ['lib/runtime.js', 'game/util/Counter.js', 'openclient/own.js', 'unsorted/Runner.js']);
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8, 'one more bump than the vendor program');
  assert.match(readFileSync(runner, 'utf8'), /static _r00000000000003 = 5/, 'a member without a name keeps what the source calls it');
});

const NEW = { A: 'q', B: 'z', id1: '_iaaaaaaaaaaaaa1', id2: '_iaaaaaaaaaaaaa2', count: '_rbbbbbbbbbbbbb1', bump: '_rbbbbbbbbbbbbb2', base: '_rbbbbbbbbbbbbb3' };

test('locals the tree calls otherwise than the import do not make a conflict', async (t) => {
  const dir = scratch(t);
  const extra = 'one(e){return e+1}two(e){return e+2}three(e){return e+3}four(e){return e+4}';
  const before = release(join(dir, 'old'), bundle({ extra }));
  const after = release(join(dir, 'new'), bundle({ ...NEW, extra }).replace('++', '+=2'), '2_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const counter = join(tree, 'code', 'game/util/Counter.js');
  const drifted = readFileSync(counter, 'utf8').replace(/\be\b/g, 't')
    .replace(/(four\(t\) \{\n\s+return t \+ 4;\n\s+\})/, '$1\n  // patch 002-five\n  five(t) {\n    return t + 5;\n  }\n  // end patch 002-five');
  assert.match(drifted, /patch 002-five/);
  writeFileSync(counter, drifted);
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work'), releaseId: '2_test' });
  assert.deepEqual(result.report.conflicts, []);
  const merged = readFileSync(counter, 'utf8');
  assert.match(merged, /this\.tally \+= 2/, 'the vendor change arrives');
  assert.match(merged, /five\(t\) \{\n\s+return t \+ 5;/, 'our change stays');
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8);
});

test('local names are taken off for the merge and put back by their key after it', async (t) => {
  const { applyStored } = await import('../lib/locals.mjs');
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
  assert.equal((await applyStored(named.text, locals['game/util/Counter.js'])).text, named.text, 'applying again changes nothing');
  const result = await update({ tree, names: { ...NAMES, locals }, oldRelease: before, newRelease: after, work: join(dir, 'work'), releaseId: '2_test' });
  assert.deepEqual(result.report.conflicts, []);
  const merged = readFileSync(counter, 'utf8');
  assert.match(merged, /this\.tally \+= 2/);
  assert.match(merged, /one\(amount\) \{\n\s+return amount \+ 1;/);
  assert.match(merged, /bump\(step\)/);
  assert.deepEqual(result.names.locals, locals);
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 8);
});

test('a local name that would capture or clash is refused', async () => {
  const { analyze, plan } = await import('../lib/scope.mjs');
  const analysis = analyze('var A = class { f(e, t) { let r = g(e); return (s) => r + t + s; } };');
  const [e, t, r, s] = analysis.locals.map((l) => l.binding);
  const reason = (binding, name) => plan(analysis, new Map([[binding, name]])).rejected[0]?.reason ?? null;
  assert.equal(reason(e, 'g'), 'g is a global used in this file');
  assert.equal(reason(t, 'r'), 'clashes with r in scope');
  assert.equal(reason(s, 'r'), 'would capture the outer r');
  assert.equal(reason(e, 'class'), 'a reserved word');
  assert.equal(reason(r, 'value'), null);
});

test('a window looked up by name is named after it, and a renamed local keeps one stored name', async () => {
  const { record } = await import('../lib/locals.mjs');
  const { propose } = await import('../lib/localrules.mjs');
  const { analyze } = await import('../lib/scope.mjs');
  const code = 'var A = class { f(w) { let e = w.findChildByName("caption_txt"); let t = w.findChildByName("ok_btn"); let h = w.findChildByName(n); return [e, t, h]; } };';
  const analysis = analyze(code);
  const { wanted } = propose(analysis.locals);
  assert.deepEqual([...wanted].map(([b, n]) => `${b.identifier.name}:${n}`), ['e:captionText', 't:okButton', 'h:childByName']);
  const store = { 'A.f': { '2:z': 't' } };
  record({ 'A.js': store }, 'A.js', analysis, new Map([[analysis.locals[2].binding, 'okButton']]));
  assert.deepEqual(store, { 'A.f': { '2:z': 'okButton' } });
});

test('stored local names come off and go back on when they trade places or name a function kept in a local', async () => {
  const { applyStored } = await import('../lib/locals.mjs');
  const vendor = `var M = class {
  f(t, a) {
    let pe = function (e) {
      return e + t;
    };
    return pe(a);
  }
};
`;
  const entries = { 'M.f': { '0:t': 'a', '1:a': 'b', '2:pe': 'toBytes' }, 'M.f/pe': { '0:e': 'value' } };
  const named = await applyStored(vendor, entries);
  assert.match(named.text, /f\(a, b\)/);
  assert.match(named.text, /toBytes = function \(value\)/);
  assert.deepEqual((await applyStored(named.text, entries)).stale, []);
  assert.equal((await applyStored(named.text, entries, 'vendor')).text, vendor);
});

test('two locals of one name in one function are told apart by the line they are declared on', async () => {
  const { resolve } = await import('../lib/locals.mjs');
  const { analyze } = await import('../lib/scope.mjs');
  const analysis = analyze('var A = class {\n  f(w) {\n    if (w) {\n      let a = w.x;\n      return a;\n    }\n    let a = w.y;\n    return a;\n  }\n};');
  assert.equal(resolve(analysis, [{ function: 'A.f', old: 'a', new: 'x' }]).rejected.length, 1);
  const { wanted } = resolve(analysis, [{ function: 'A.f', line: 4, old: 'a', new: 'first' }, { function: 'A.f', line: 7, old: 'a', new: 'second' }]);
  assert.deepEqual([...wanted.values()], ['first', 'second']);
});

test('a conflict that is only a patch next to changed vendor lines settles itself', async () => {
  const { settlePatchEdges } = await import('../lib/merge.mjs');
  const hunk = (ours) => `a\n<<<<<<< ours\n${ours}||||||| old release\nx1\nx2\n=======\ny1\ny2\n>>>>>>> new release\nb\n`;
  const patch = (id) => `// patch ${id}\np\n// end patch ${id}\n`;
  assert.deepEqual(settlePatchEdges(hunk(`x1\nx2\n${patch('001-a')}`)), { text: `a\ny1\ny2\n${patch('001-a')}b\n`, settled: 1 });
  assert.equal(settlePatchEdges(hunk(`${patch('001-a')}x1\nx2\n${patch('002-b')}`)).text, `a\n${patch('001-a')}y1\ny2\n${patch('002-b')}b\n`);
  assert.equal(settlePatchEdges(hunk(`x1\n${patch('001-a')}x2\n`)).settled, 0, 'a patch inside the changed lines stays a conflict');
  assert.equal(settlePatchEdges(hunk(`x1\nx3\n${patch('001-a')}`)).settled, 0, 'a change here outside a patch stays a conflict');
});

test('string decoders and copies of the name helper leave the bundle, and the program runs the same', async () => {
  const { decodeStrings } = await import('../lib/decode.mjs');
  const { dropNameHelpers } = await import('../lib/unscramble.mjs');
  const script = `${HELPERS}function T(){var t=["b","a"];return T=n(function(){return t},"_0x1"),T()}n(T,"_0x1");`
    + 'function D(i,e){i=i-5;var t=T();return t[i]}n(D,"_0x2");(function(e,t){let r=D;let a=e();for(;;)try{if(a[0]==="a")break;a.push(a.shift())}catch{a.push(a.shift())}})(T,1);var W=D;'
    + 'var d=Object.defineProperty,c=n((i,e)=>d(i,"name",{value:e,configurable:!0}),"__name");'
    + 'var K=class{static{n(this,"K")}static{c(this,"K")}f(){let e=D;return c(()=>1,D(5)).name+D(6)}};globalThis.result=new K().f();';
  const decoded = decodeStrings(script);
  assert.deepEqual([decoded.replaced, decoded.left], [2, 0]);
  const clean = dropNameHelpers(decoded.text);
  assert.equal(clean, `${HELPERS}var K=class{static{n(this,"K")}f(){return n(()=>1,"a").name+"b"}};globalThis.result=new K().f();`);
  assert.equal(run(clean), run(script));
});

test('operations and texts moved into an object with random keys go back to where they are used', async () => {
  const { dropErrorSalts, foldStoredValues } = await import('../lib/unscramble.mjs');
  const stored = 'aBcde:n(function(r,a){return r>=a},"aBcde"),fGhij:n(function(r,a){return r+a},"fGhij"),kLmno:n(function(r,a,b){return r(a,b)},"kLmno"),pQrst:"unload"';
  const script = `function f(x,y,z,g){let s={${stored}},w=2;if(!s.aBcde(x,y)&&s.aBcde(s.fGhij(x,1),y||z))return s.kLmno(g,s.fGhij(x,y)*2,s.pQrst);`
    + 'return x-s.fGhij(y,z)+{uVwxy:n(function(d,c){return d<c},"uVwxy")}.uVwxy(x,w)}';
  assert.equal(foldStoredValues(script), 'function f(x,y,z,g){let w=2;if(!(x>=y)&&x+1>=(y||z))return g((x+y)*2,"unload");return x-(y+z)+(x<w)}');
  assert.equal(foldStoredValues('function f(a,b){let s={KqWRR:n(function(f,l){return f==l},"KqWRR")};return!s.KqWRR(a,null)&&b}'), 'function f(a,b){return a!=null&&b}');
  const plain = 'function f(){let c={color:"red"};return c.color}';
  assert.equal(foldStoredValues(plain), plain, 'an object of its own stays');
  assert.equal(dropErrorSalts('throw new Error(`46bc21bea416e25b ${e}`)'), 'throw new Error(`${e}`)');
});

test('a function cut into the cases of a switch runs from top to bottom again', async () => {
  const { straightenOrder } = await import('../lib/unscramble.mjs');
  const script = 'function f(a){let t="2|0|1".split("|"),r=0,k=1;for(;;){switch(t[r++]){case"0":a.push(k);continue;case"1":return a;case"2":a&&a.push(0);continue}break}}';
  assert.equal(straightenOrder(script), 'function f(a){let k=1;a&&a.push(0);a.push(k);return a;}');
});

test('a member in changed code goes with its use: not to a new one beside it, and nothing goes to what is gone', async () => {
  const { nameVotes } = await import('../lib/align.mjs');
  const [oldA, oldB, newA, newB] = ['_r0000000000000a', '_r0000000000000b', '_r1111111111111a', '_r1111111111111b'];
  const before = `var A=class{x=[];update(e){this.${oldA}(e!==0);this.${oldB}=[]}${oldA}(e){return e?1:2}}`;
  const after = `var A=class{x=[];${newB}=!1;update(e){try{this.${newB}=!0}finally{this.${newB}=!1}this.${newA}(e!==0)}${newA}(e){return e?1:2}}`;
  const { member } = nameVotes([[0, 0, false]], [tokenize(before)], [tokenize(after)]);
  assert.deepEqual([...member].map(([name, { to }]) => [name, to]), [[oldA, newA]]);
  assert.deepEqual(tokenize('x={uX:n,b:c?d:e}').filter((t) => t.kind === 'variable').map((t) => t.value), ['x', 'n', 'c', 'd', 'e'], 'a property is no variable');
});

test('message numbers live in a file of their own and come back in the program', async () => {
  const { joinNumbers, splitNumbers } = await import('../lib/messages.mjs');
  const table = Array.from({ length: 60 }, (_, i) => `this.events[${100 + i}] = Event${i};`).join('\n');
  const { text, ids } = splitNumbers(`${table}\nthis.composers[7] = Ping;\nthis.composers[8] = Ping;`);
  assert.match(text, /this\.events\[messageIds\.events\.Event3\] = Event3;/);
  assert.deepEqual(ids.composers, { Ping: 7 }, 'a second number of one class stays in the table');
  assert.equal(joinNumbers(text, () => ids), `${table}\nthis.composers[7] = Ping;\nthis.composers[8] = Ping;`);
  assert.equal(splitNumbers('this.events[1] = One;'), null);
  assert.throws(() => joinNumbers('messageIds.events.Gone', () => ids), /no number for events\.Gone/);
});

test('a local name goes with its variable when the code around it changes, never with its place', async () => {
  const { carryLocals } = await import('../lib/locals.mjs');
  const before = 'var W = class { constructor(e) { this.events = e; let { assets: t, windows: r } = e; this.window = r.build(t.find("warning")); } };';
  const after = 'var W = class { constructor(e, t, r = false) { this.asked = r; this.events = e; this.confirm = t; let { assets: a, windows: s } = e; this.window = s.build(a.find("warning")); } };';
  const { entries, dropped } = carryLocals(before, after, { 'W.constructor': { '0:e': 'controller', '1:t': 'assets', '2:r': 'windows' } });
  assert.deepEqual(entries, { 'W.constructor': { '0:e': 'controller', '3:a': 'assets', '4:s': 'windows' } });
  assert.equal(dropped, 0);
  const moved = carryLocals('var a = () => { let e = b.split("_"); return e; };', 'var a = () => { let e = b.indexOf("_"); return e; };', { a: { '0:e': 'parts' } });
  assert.deepEqual(moved.doubtful, [{ function: 'a', name: 'parts' }], 'a name whose variable has another value is listed');
});

test('unnamed lists the locals that still go by the letters of the build, not ours', async () => {
  const { unnamedLocals } = await import('../lib/locals.mjs');
  const { analyze } = await import('../lib/scope.mjs');
  const text = 'var A = class {\n  f(count, e) {\n    // patch 001-a\n    let t = 1;\n    // end patch 001-a\n    return count + e + t;\n  }\n};\n';
  assert.deepEqual(unnamedLocals(analyze(text), { 'A.f': { '0:r': 'count' } }).map((l) => l.name), ['e']);
});

test('names carried through releases in between keep none of their hashes', async (t) => {
  const dir = scratch(t);
  const added = (script, id, member) => script.replace('globalThis.result', `var C=class{static{n(this,"${id}")}${member}=2};globalThis.result`);
  const before = release(join(dir, 'old'), bundle());
  const middle = release(join(dir, 'mid'), added(bundle({ A: 'j', B: 'k', id1: '_iccccccccccccc1', id2: '_iccccccccccccc2', count: '_rccccccccccccc1', bump: '_rccccccccccccc2', base: '_rccccccccccccc3' }),
    '_iccccccccccccc4', '_rccccccccccccc4'), '2_test');
  const after = release(join(dir, 'new'), added(bundle(NEW), '_iaaaaaaaaaaaaa4', '_rbbbbbbbbbbbbb4'), '3_test');
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names: NAMES, out: tree });
  const result = await update({ tree, names: NAMES, oldRelease: before, newRelease: after, work: join(dir, 'work'), releaseId: '3_test', via: [middle] });
  assert.equal(result.names.classes.q.name, 'Counter');
  assert.equal(result.names.members._rbbbbbbbbbbbbb1, 'tally');
  const written = JSON.stringify(result.names);
  assert.equal(/_[ri]c{13}\d/.test(written), false, 'nothing of the release in between');
  assert.equal(result.names.bindings.C ?? result.names.classes.C, undefined, 'a class new in between stays without a name');
  assert.equal(run(assemble(join(tree, 'code'), result.names)), 7);
});

test('a class the new release only moved keeps its name', async (t) => {
  const dir = scratch(t);
  const mover = (name, id) => `var ${name}=class{static{n(this,"${id}")}static size=3;grow(e){return e*3}};`;
  const before = release(join(dir, 'old'), bundle().replace('var B=', `${mover('D', '_i00000000000004')}var B=`));
  const after = release(join(dir, 'new'), bundle(NEW).replace('var q=', `${mover('w', '_iaaaaaaaaaaaaa4')}var q=`), '2_test');
  const names = { ...NAMES, classes: { ...NAMES.classes, D: { name: 'Mover', dir: 'game/util' } } };
  const tree = join(dir, 'tree');
  await importRelease({ release: before, names, out: tree });
  const result = await update({ tree, names, oldRelease: before, newRelease: after, work: join(dir, 'work'), releaseId: '2_test' });
  assert.equal(result.report.units.removed, 0);
  assert.equal(result.names.classes.w.name, 'Mover');
  assert.match(readFileSync(join(tree, 'code', 'game/util/Mover.js'), 'utf8'), /var Mover = class \{/);
  assert.equal(readFileSync(join(tree, 'code', ORDER), 'utf8').trim().split('\n').filter((f) => f.includes('Mover')).length, 1);
});

test('a moved unit is paired by likeness only when it is big enough to tell apart', () => {
  const shape = (text) => shapeOf(tokenize(text));
  const enumOf = (id, v) => shape(`var e=class{static{n(this,"${id}")}static _r00000000000001=${v[0]};static _r00000000000002=${v[1]};static _r00000000000003=${v[2]}};`);
  const body = (id, k) => shape(`var b=class{static{n(this,"${id}")}${Array.from({ length: 8 }, (_, i) => `m${i}(e){return e*${i}+${k}}`).join('')}};`);
  const old = [shape('var a=1;'), enumOf('_i00000000000001', [0, 1, 2]), body('_i00000000000002', 1), shape('var c="end";')];
  const now = [shape('var a=1;'), shape('var c="end";'), body('_iaaaaaaaaaaaaa2', 2), enumOf('_iaaaaaaaaaaaaa1', [0, 1, 3])];
  assert.ok(likeness(old[1], now[3]) >= 0.8);
  assert.deepEqual(alignUnits(old, now), [[0, 0, true], [2, 2, false], [3, 1, true]]);
});

test('a program the bundle carries as text gets a readable file of its own and compiles back to the same program', async (t) => {
  const dir = scratch(t);
  const worklet = 'var q=Object.defineProperty;var o=(r,a)=>q(r,"name",{value:a,configurable:!0});var h=class{static{o(this,"_i00000000000007")}_r00000000000001=1;run(a){return a?(this._r00000000000001++,!0):!1}};registerProcessor("x",h);';
  const vendor = release(join(dir, 'vendor'), bundle({ extra: '' }).replace(/globalThis\.result=([^;]*);/, (_, value) => `var w=\`${worklet}\`;globalThis.result=${value};globalThis.worklet=w;`));
  const names = { ...NAMES, ids: { _i00000000000007: 'Mixer' } };
  const tree = join(dir, 'tree');
  await importRelease({ release: vendor, names, out: tree });
  const files = readFileSync(join(tree, 'code', ORDER), 'utf8').trim().split('\n');
  const holder = files.find((f) => readFileSync(join(tree, 'code', f), 'utf8').includes('__OC_PROGRAM__'));
  const program = readFileSync(join(tree, 'code', holder.replace(/\.js$/, '.worklet.js')), 'utf8');
  assert.match(program, /var Mixer = class \{/);
  assert.match(program, /__name\(this, "Mixer"\);/);
  assert.match(program, /this\.tally\+\+/, 'a member takes its name inside the program too');
  assert.deepEqual(verifyTree({ release: vendor, names, tree }), []);
  const built = assemble(join(tree, 'code'), names);
  assert.match(built, /registerProcessor\("x",/);
});

const tools = fileURLToPath(new URL('..', import.meta.url));
const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@localhost', ...args], { cwd, encoding: 'utf8' });
const snapshot = (dir, files) => Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f)).toString('base64')]));

async function updateCommand(t) {
  const dir = scratch(t);
  const [here, repo, vendor] = [join(dir, 'tools'), join(dir, 'oc'), join(dir, 'vendor')];
  mkdirSync(here);
  copyFileSync(join(tools, 'tools.mjs'), join(here, 'tools.mjs'));
  for (const link of ['lib', 'node_modules']) symlinkSync(join(tools, link), join(here, link));
  writeFileSync(join(here, '.gitignore'), 'lib\nnode_modules\n.data/\n');
  writeFileSync(join(here, 'state.json'), JSON.stringify({ active: '1', source: 'old', sha256: 'aa' }));
  writeFileSync(join(here, 'names.json'), JSON.stringify(NAMES));
  const before = release(join(vendor, '1'), bundle());
  release(join(vendor, '2'), bundle({ ...NEW, extra: 'reset(){this._rbbbbbbbbbbbbb1=0}' }), '2_test');
  await importRelease({ release: before, names: NAMES, out: join(repo, 'src') });
  for (const cwd of [here, repo]) {
    git(cwd, 'init', '-q');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', 'start');
  }
  const env = { ...process.env, OC_REPO: repo, OC_VENDOR: vendor };
  const run = (...args) => spawnSync(process.execPath, [join(here, 'tools.mjs'), 'update', ...args], { encoding: 'utf8', env });
  const files = () => [...walk(join(repo, 'src')).map((f) => join('..', 'oc', 'src', f)), 'names.json', 'state.json'];
  return { here, repo, vendor, run, files };
}

test('update refuses a tree with uncommitted changes unless forced, and a dry run changes nothing', async (t) => {
  const { here, repo, run, files } = await updateCommand(t);
  const counter = join(repo, 'src', 'code', 'game/util/Counter.js');
  writeFileSync(counter, readFileSync(counter, 'utf8') + '// ours\n');
  const refused = run('2');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /commit first[\s\S]*src\/code\/game\/util\/Counter\.js/);
  const kept = snapshot(here, files());
  const dry = run('2', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run: the merged tree is in/);
  assert.deepEqual(snapshot(here, files()), kept);
  assert.match(readFileSync(join(here, '.data', 'dry-run', 'code', 'game/util/Counter.js'), 'utf8'), /reset\(\)/);
  const forced = run('2', '--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(readFileSync(counter, 'utf8'), /reset\(\)[\s\S]*\/\/ ours/);
});

test('update points state.json at the new release and its pinned source, or at no source when it has none', async (t) => {
  const { here, vendor, run } = await updateCommand(t);
  const state = () => JSON.parse(readFileSync(join(here, 'state.json'), 'utf8'));
  const result = run('2');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(state(), { active: '2' });
  assert.match(result.stdout, /has no native-release\.json/);
  git(here, 'checkout', '-q', '--', 'state.json', 'names.json');
  writeFileSync(join(vendor, '2', 'native-release.json'), JSON.stringify({ releaseId: '2_test', source: 'https://cdn/2/native-release.json', clientAsar: { sha256: 'bb' } }));
  assert.equal(run('2', '--force').status, 0);
  assert.deepEqual(state(), { active: '2', source: 'https://cdn/2/native-release.json', sha256: 'bb' });
});
