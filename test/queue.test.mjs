import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRelease } from '../lib/queue.mjs';

const pull = (id, state, merged = false) => ({
  head: { ref: `habbo-${id}` },
  state,
  merged_at: merged ? 'then' : null,
});
const next = (options) => nextRelease({ active: '148_a', seen: [], live: ['148_a'], pulls: [[], []], ...options });

test('releases come one at a time, in order, also those no site serves any more', () => {
  const seen = ['147_a', '148_a', '149_a', '150_a'];
  assert.equal(next({}), null);
  assert.equal(next({ live: ['150_a', '147_a'] }), '150_a');
  assert.equal(next({ seen, live: ['150_a'] }), '149_a');
  const done = [pull('149_a', 'closed', true)];
  assert.equal(next({ active: '149_a', seen, live: ['150_a'], pulls: [done, done] }), '150_a');
  assert.equal(next({ active: '150_a', seen, live: ['150_a', '148_a'] }), null);
});

test('nothing starts while an update is open, except the pull request that is missing for it', () => {
  const seen = ['149_a', '150_a'];
  const open = [pull('149_a', 'open')];
  assert.equal(next({ seen, pulls: [open, open] }), null);
  assert.equal(next({ seen, pulls: [open, []] }), '149_a');
  assert.equal(next({ seen, pulls: [open, [pull('149_a', 'closed', true)]] }), null);
  assert.equal(next({ seen, pulls: [[{ head: { ref: 'fix' }, state: 'open' }], []] }), '149_a');
});

test('of builds with one number the last counts, a rebuild of the active one too, and a declined one is left out', () => {
  assert.equal(next({ seen: ['149_a', '149_b', '150_a'] }), '149_b');
  assert.equal(next({ live: ['148_b', '147_a'] }), '148_b');
  const declined = [pull('149_a', 'closed')];
  assert.equal(next({ seen: ['149_a', '150_a'], pulls: [declined, []] }), '150_a');
  assert.equal(next({ live: ['148_b'], pulls: [[pull('148_b', 'closed')], []] }), null);
});
