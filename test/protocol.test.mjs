import test from 'node:test';
import assert from 'node:assert/strict';

test('a protocol file gives every named message of a vendor bundle its id, with its hello and key', async () => {
  const { releaseProtocol, readHello, readKey, readTable } = await import('../lib/protocol.mjs');
  const script = `x,Vct=["a_b","c"],BH=class{_t="FLASH34";h(){let e="9_classic-js-ab",t=1;return[e,this._t,t,2,Vct.length,...Vct]}};k="${'AB'.repeat(128)}";T=class{constructor(){this.events[12]=Pq;this.composers[4e3]=OH;this.composers[7]=Zz}}`;
  assert.deepEqual(readHello(script, '9_classic-js-ab'), { type: 'FLASH34', capabilities: ['a_b', 'c'] });
  assert.equal(readKey(script), 'AB'.repeat(128));
  assert.deepEqual(readTable(script), [
    { kind: 'events', id: 12, variable: 'Pq' },
    { kind: 'composers', id: 4000, variable: 'OH' },
    { kind: 'composers', id: 7, variable: 'Zz' },
  ]);
  const names = { classes: { Pq: { name: 'PingEvent' }, OH: { name: 'HelloComposer' } } };
  const { protocol, unnamed } = releaseProtocol({ script, releaseId: '9_classic-js-ab', names });
  assert.deepEqual(
    [protocol.events, protocol.composers, protocol.hello],
    [
      { PingEvent: 12 },
      { HelloComposer: 4000 },
      { release: '9_classic-js-ab', type: 'FLASH34', capabilities: ['a_b', 'c'] },
    ],
  );
  assert.deepEqual(unnamed, ['composers Zz (7)']);
});
