import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHab, writeHab } from '../lib/hab.mjs';
import { unpack } from '../lib/assets.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));

test('a protocol file gives every named message of a vendor bundle its id, with its hello and key', async () => {
  const { releaseProtocol, readHello, readKey, readTable } = await import('../lib/protocol.mjs');
  const script = `x,Vct=["a_b","c"],BH=class{_t="FLASH34";h(){let e="9_classic-js-ab",t=1;return[e,this._t,t,2,Vct.length,...Vct]}};k="${'AB'.repeat(128)}";T=class{constructor(){this.events[12]=Pq;this.composers[4e3]=OH;this.composers[7]=Zz}}`;
  assert.deepEqual(readHello(script, '9_classic-js-ab'), { type: 'FLASH34', capabilities: ['a_b', 'c'] });
  assert.equal(readKey(script), 'AB'.repeat(128));
  assert.deepEqual(readTable(script), [{ kind: 'events', id: 12, variable: 'Pq' }, { kind: 'composers', id: 4000, variable: 'OH' }, { kind: 'composers', id: 7, variable: 'Zz' }]);
  const names = { classes: { Pq: { name: 'PingEvent' }, OH: { name: 'HelloComposer' } } };
  const { protocol, unnamed } = releaseProtocol({ script, releaseId: '9_classic-js-ab', names });
  assert.deepEqual([protocol.events, protocol.composers, protocol.hello], [{ PingEvent: 12 }, { HelloComposer: 4000 }, { release: '9_classic-js-ab', type: 'FLASH34', capabilities: ['a_b', 'c'] }]);
  assert.deepEqual(unnamed, ['composers Zz (7)']);
});

test('the locals of a new build take the names of the old one where the code lines up, and nothing is captured', async () => {
  const { alignLocals } = await import('../lib/locals.mjs');
  const base = 'var A = class { #t = 1; f(e, r, t) { let i = r + t; this.x = { r }; return e(i, this.#t); } };';
  const theirs = 'var A = class { #t = 1; f(e, t, r) { let a = t + r; this.x = { t }; return e(a, this.#t); } g(r) { let t = 1; return r + t; } };';
  assert.equal(alignLocals(base, theirs), 'var A = class { #t = 1; f(e, r, t) { let i = r + t; this.x = { t: r }; return e(i, this.#t); } g(r) { let t = 1; return r + t; } };');
});

test('a build makes private members public under their class, and the names file renames them in the source', async () => {
  const { publicFields } = await import('../lib/private.mjs');
  const { privateNames } = await import('../lib/import.mjs');
  assert.equal(publicFields('var A = class B { #x = 1; static #y; get(o) { return #x in o ? this.#x + B.#y : 0; } };'),
    'var A = class B { B$x = 1; static B$y; get(o) { return "B$x" in o ? this.B$x + B.B$y : 0; } };');
  assert.equal(privateNames('class C { #e = 1; f() { return this.#e + this.#t; } }', { e: 'socket' }), 'class C { #socket = 1; f() { return this.#socket + this.#t; } }');
});
