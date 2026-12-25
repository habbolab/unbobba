import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchRelease, fetchReleases, liveReleases, unpackAsar } from '../lib/fetch.mjs';
import { findRelease, listReleases } from '../lib/releases.mjs';
import { scratch } from './helpers.mjs';
import { asar, build, hotel, sha, site } from './hotel.mjs';

test('an asar unpacks into its folders and refuses entries that leave them', (t) => {
  const dir = scratch(t);
  unpackAsar(build('1_a', 'code'), join(dir, 'out'));
  assert.equal(readFileSync(join(dir, 'out', 'habbo-air', 'HabboAirLauncher.app.js'), 'utf8'), 'code');
  const evil = Buffer.from(asar({ xx: '' }).toString('latin1').replace('"xx"', '".."'), 'latin1');
  assert.throws(() => unpackAsar(evil, join(dir, 'evil')), /unsafe entry/);
});

test('every build gets a folder of its own, and a number stands for the build fetched last', async (t) => {
  const into = scratch(t);
  const served = {};
  const base = await hotel(t, served);
  const lines = [];
  const fetchAll = () => fetchReleases({ into, sites: [base], log: (line) => lines.push(line) });
  site(served, base, '7_a');
  assert.deepEqual(await fetchAll(), { releases: ['7_a'], failed: [] });
  await fetchAll();
  site(served, base, '7_b');
  assert.deepEqual((await fetchAll()).releases, ['7_a', '7_b']);
  site(served, base, '10_a');
  assert.deepEqual((await fetchAll()).releases, ['7_a', '7_b', '10_a']);
  assert.deepEqual(lines, ['new: 7_a', 'new: 7_b', 'new: 10_a']);
  assert.equal(findRelease(into, '7'), join(into, '7_b'));
  assert.equal(findRelease(into, '7_a'), join(into, '7_a'));
  assert.equal(findRelease(into, '8'), null);
});

test('a download must be the release it says, from the same host, with the hash it gives', async (t) => {
  const dir = scratch(t);
  const into = join(dir, 'vendor');
  writeFileSync(join(dir, 'kept'), 'x');
  const served = {};
  const base = await hotel(t, served);
  const take = async (id, options, pin = {}) => {
    site(served, base, id, options);
    return fetchRelease({ source: `${base}/clients/${id}/native-release.json`, into, ...pin });
  };
  const from = (archive, sha256) => ({ native: { clientAsar: { archive, sha256 } } });
  await assert.rejects(take('.._evil'), /is not a release id/);
  await assert.rejects(take('_evil'), /is not a release id/);
  await assert.rejects(take('9_a', from('app.asar', undefined)), /gives no sha256/);
  await assert.rejects(take('9_a', from('app.asar', 'f'.repeat(64))), /sha256 .*, expected f/);
  await assert.rejects(take('9_a', from('https://elsewhere.test/app.asar', 'f')), /another host/);
  const elsewhere = await hotel(t, { '/app.asar': build('9_a') });
  served['/moved.asar'] = { location: `${elsewhere}/app.asar` };
  await assert.rejects(take('9_a', from('/moved.asar', sha(build('9_a')))), /another host/);
  await assert.rejects(take('9_a', { archive: build('8_a') }), /its archive holds 8_a/);
  await assert.rejects(take('9_a', {}, { sha256: 'f'.repeat(64) }), /sha256/);
  await assert.rejects(take('9_a', {}, { release: '9_b' }), /serves 9_a, not 9_b/);
  assert.deepEqual(listReleases(into), []);
  assert.equal(await take('9_a', {}, { release: '9_a', sha256: sha(build('9_a')) }), '9_a');
  assert.deepEqual(readdirSync(dir).sort(), ['kept', 'vendor']);
});

test('a site that does not answer is reported, not skipped silently', async (t) => {
  const base = await hotel(t, {});
  const lines = [];
  const log = (line) => lines.push(line);
  assert.deepEqual(await fetchReleases({ into: scratch(t), sites: [base], log }), { releases: [], failed: [base] });
  assert.deepEqual(await liveReleases([base], log), {});
  assert.equal(lines.length, 2);
  assert.match(lines[1], /HTTP 404/);
});
