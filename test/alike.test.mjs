import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { carryNames } from '../lib/carry.mjs';
import { HELPERS, release, scratch } from './helpers.mjs';

const hash = (kind, build, n) => `_${kind}${build}${String(n).padStart(13, '0')}`;

// Classes that differ only in the constant they give, and the list of those constants.
const build = (letter, codes, { values = true } = {}) => {
  const list = codes.map(([key, value]) => `static ${hash('r', letter, key)}=${values ? value : 0}`).join(';');
  const classes = codes.map(
    ([key], i) =>
      `var ${letter}${i}=class{static{n(this,"${hash('i', letter, key)}")}get code(){return ${letter}Z.${hash('r', letter, key)}}};`,
  );
  return `${HELPERS}var ${letter}Z=class{static{n(this,"${hash('i', letter, 99)}")}${list}};${classes.join('')}`;
};
const NAMES = {
  release: '1_test',
  classes: { aZ: { name: 'Codes' }, a0: { name: 'WalksOff' }, a1: { name: 'Leaves' } },
  members: { [hash('r', 'a', 2)]: 'WALKS_OFF', [hash('r', 'a', 3)]: 'LEAVES' },
};
const namesOf = (names) =>
  Object.fromEntries(Object.entries(names.classes).map(([variable, { name }]) => [variable, name]));
const OLD = [
  [2, 12],
  [3, 13],
];

const carried = (t, before, after) => {
  const dir = scratch(t);
  return carryNames({
    names: NAMES,
    oldRelease: release(join(dir, 'old'), before),
    releases: [release(join(dir, 'new'), after, '2_test')],
  });
};

test('a new class that looks like the ones beside it does not take their names', (t) => {
  const names = carried(t, build('a', OLD), build('b', [[1, 11], ...OLD]));
  assert.deepEqual(namesOf(names), { bZ: 'Codes', b1: 'WalksOff', b2: 'Leaves' });
  assert.equal(names.members[hash('r', 'b', 2)], 'WALKS_OFF');
});

test('as many alike as before, one gone and one new, still keep their own names', (t) => {
  const names = carried(t, build('a', OLD), build('b', [[1, 11], OLD[0]]));
  assert.deepEqual(namesOf(names), { bZ: 'Codes', b1: 'WalksOff' });
});

test('classes nothing tells apart get no name', (t) => {
  const names = carried(t, build('a', OLD, { values: false }), build('b', [[1, 11], ...OLD], { values: false }));
  assert.deepEqual(namesOf(names), { bZ: 'Codes' });
});
