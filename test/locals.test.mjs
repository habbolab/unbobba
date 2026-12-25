import test from 'node:test';
import assert from 'node:assert/strict';
import { alignLocals, applyStored, carryLocals, record, resolve, unnamedLocals } from '../lib/locals.mjs';
import { propose } from '../lib/localrules.mjs';
import { nameAsProposed } from '../lib/name-locals.mjs';
import { analyze, plan } from '../lib/scope.mjs';
import { scratch } from './helpers.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('a local name that would capture or clash is refused', async () => {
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
  const code =
    'var A = class { f(w) { let e = w.findChildByName("caption_txt"); let t = w.findChildByName("ok_btn"); let h = w.findChildByName(n); return [e, t, h]; } };';
  const analysis = analyze(code);
  const { wanted } = propose(analysis.locals);
  assert.deepEqual(
    [...wanted].map(([b, n]) => `${b.identifier.name}:${n}`),
    ['e:captionText', 't:okButton', 'h:childByName'],
  );
  const store = { 'A.f': { '2:z': 't' } };
  record({ 'A.js': store }, 'A.js', analysis, new Map([[analysis.locals[2].binding, 'okButton']]));
  assert.deepEqual(store, { 'A.f': { '2:z': 'okButton' } });
});

test('stored local names come off and go back on when they trade places or name a function kept in a local', async () => {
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
  const analysis = analyze(
    'var A = class {\n  f(w) {\n    if (w) {\n      let a = w.x;\n      return a;\n    }\n    let a = w.y;\n    return a;\n  }\n};',
  );
  assert.equal(resolve(analysis, [{ function: 'A.f', old: 'a', new: 'x' }]).rejected.length, 1);
  const { wanted } = resolve(analysis, [
    { function: 'A.f', line: 4, old: 'a', new: 'first' },
    { function: 'A.f', line: 7, old: 'a', new: 'second' },
  ]);
  assert.deepEqual([...wanted.values()], ['first', 'second']);
});

test('a local name goes with its variable when the code around it changes, never with its place', async () => {
  const before =
    'var W = class { constructor(e) { this.events = e; let { assets: t, windows: r } = e; this.window = r.build(t.find("warning")); } };';
  const after =
    'var W = class { constructor(e, t, r = false) { this.asked = r; this.events = e; this.confirm = t; let { assets: a, windows: s } = e; this.window = s.build(a.find("warning")); } };';
  const { entries, dropped } = carryLocals(before, after, {
    'W.constructor': { '0:e': 'controller', '1:t': 'assets', '2:r': 'windows' },
  });
  assert.deepEqual(entries, { 'W.constructor': { '0:e': 'controller', '3:a': 'assets', '4:s': 'windows' } });
  assert.equal(dropped, 0);
  const moved = carryLocals(
    'var a = () => { let e = b.split("_"); return e; };',
    'var a = () => { let e = b.indexOf("_"); return e; };',
    { a: { '0:e': 'parts' } },
  );
  assert.deepEqual(
    moved.doubtful,
    [{ function: 'a', name: 'parts' }],
    'a name whose variable has another value is listed',
  );
});

test('unnamed lists the locals that still go by the letters of the build, not ours', async () => {
  const text =
    'var A = class {\n  f(count, e) {\n    // patch 001-a\n    let t = 1;\n    // end patch 001-a\n    return count + e + t;\n  }\n};\n';
  assert.deepEqual(
    unnamedLocals(analyze(text), { 'A.f': { '0:r': 'count' } }).map((l) => l.name),
    ['e'],
  );
});

test('the locals of a new build take the names of the old one where the code lines up, and nothing is captured', async () => {
  const base = 'var A = class { #t = 1; f(e, r, t) { let i = r + t; this.x = { r }; return e(i, this.#t); } };';
  const theirs =
    'var A = class { #t = 1; f(e, t, r) { let a = t + r; this.x = { t }; return e(a, this.#t); } g(r) { let t = 1; return r + t; } };';
  const aligned = (await alignLocals(base, theirs)).replace(/\s+/g, ' ');
  assert.match(aligned, /f\(e, r, t\) \{ let i = r \+ t; this\.x = \{ t: r \}; return e\(i, this\.#t\); \}/);
  assert.match(aligned, /g\(r\) \{ let t = 1; return r \+ t; \}/);
});

test('a refused name for a local leaves the name it has in names.json', async (t) => {
  const code = scratch(t);
  writeFileSync(join(code, 'a.js'), 'var A = class {\n  f(amount) {\n    return amount + 1;\n  }\n};\n');
  const locals = { 'a.js': { 'A.f': { '0:e': 'amount' } } };
  const report = await nameAsProposed({
    code,
    locals,
    proposal: [{ file: 'a.js', function: 'A.f', old: 'amount', new: 'class' }],
  });
  assert.equal(report.refused[0].reason, 'a reserved word');
  assert.deepEqual(locals, { 'a.js': { 'A.f': { '0:e': 'amount' } } });
  assert.match(readFileSync(join(code, 'a.js'), 'utf8'), /f\(amount\)/);
});

test('a proposal without a name is refused, and a file that does not parse leaves the others alone', async (t) => {
  const dir = scratch(t);
  const text = 'var A = class { f(e) { return e; } };\n';
  writeFileSync(join(dir, 'A.js'), text);
  writeFileSync(join(dir, 'B.js'), '<<<<<<< ours\n');
  const bare = await nameAsProposed({ code: dir, proposal: [{ file: 'A.js', old: 'e' }], locals: {} });
  assert.equal(bare.refused[0].reason, 'needs old and new');
  const proposal = [
    { file: 'A.js', old: 'e', new: 'value' },
    { file: 'B.js', old: 'e', new: 'value' },
  ];
  await assert.rejects(nameAsProposed({ code: dir, proposal, locals: {} }), /^Error: B\.js: /);
  assert.equal(readFileSync(join(dir, 'A.js'), 'utf8'), text);
});
