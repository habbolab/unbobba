import test from 'node:test';
import assert from 'node:assert/strict';
import { alignUnits, likeness, nameVotes, shapeOf, tokenize } from '../lib/align.mjs';

test('a member in changed code goes with its use: not to a new one beside it, and nothing goes to what is gone', async () => {
  const [oldA, oldB, newA, newB] = ['_r0000000000000a', '_r0000000000000b', '_r1111111111111a', '_r1111111111111b'];
  const before = `var A=class{x=[];update(e){this.${oldA}(e!==0);this.${oldB}=[]}${oldA}(e){return e?1:2}}`;
  const after = `var A=class{x=[];${newB}=!1;update(e){try{this.${newB}=!0}finally{this.${newB}=!1}this.${newA}(e!==0)}${newA}(e){return e?1:2}}`;
  const { member } = nameVotes([[0, 0, false]], [tokenize(before)], [tokenize(after)]);
  assert.deepEqual(
    [...member].map(([name, { to }]) => [name, to]),
    [[oldA, newA]],
  );
  assert.deepEqual(
    tokenize('x={uX:n,b:c?d:e}')
      .filter((t) => t.kind === 'variable')
      .map((t) => t.value),
    ['x', 'n', 'c', 'd', 'e'],
    'a property is no variable',
  );
});

test('a moved unit is paired by likeness only when it is big enough to tell apart', () => {
  const shape = (text) => shapeOf(tokenize(text));
  const enumOf = (id, v) =>
    shape(
      `var e=class{static{n(this,"${id}")}static _r00000000000001=${v[0]};static _r00000000000002=${v[1]};static _r00000000000003=${v[2]}};`,
    );
  const body = (id, k) =>
    shape(
      `var b=class{static{n(this,"${id}")}${Array.from({ length: 8 }, (_, i) => `m${i}(e){return e*${i}+${k}}`).join('')}};`,
    );
  const old = [
    shape('var a=1;'),
    enumOf('_i00000000000001', [0, 1, 2]),
    body('_i00000000000002', 1),
    shape('var c="end";'),
  ];
  const now = [
    shape('var a=1;'),
    shape('var c="end";'),
    body('_iaaaaaaaaaaaaa2', 2),
    enumOf('_iaaaaaaaaaaaaa1', [0, 1, 3]),
  ];
  assert.ok(likeness(old[1], now[3]) >= 0.8);
  assert.deepEqual(alignUnits(old, now), [
    [0, 0, true],
    [2, 2, false],
    [3, 1, true],
  ]);
});
