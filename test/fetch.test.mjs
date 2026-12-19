import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchRelease, fetchReleases, liveReleases, pinState, releaseIdOf, unpackAsar } from '../lib/fetch.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));

function asar(files) {
  const header = { files: {} };
  const bodies = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/');
    let node = header;
    for (const dir of parts.slice(0, -1)) node = (node.files[dir] ??= { files: {} });
    const body = Buffer.from(text);
    node.files[parts.at(-1)] = { size: body.length, offset: String(offset) };
    bodies.push(body);
    offset += body.length;
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4)]);
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + padded.length, 4);
  head.writeUInt32LE(4 + padded.length, 8);
  head.writeUInt32LE(json.length, 12);
  return Buffer.concat([head, padded, ...bodies]);
}

const build = (releaseId, script = releaseId) => asar({
  'release-manifest.json': JSON.stringify({ releaseId }),
  'habbo-air/HabboAirLauncher.app.js': script,
});
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function hotel(t, served) {
  const server = createServer((req, res) => {
    const body = served[req.url];
    if (body === undefined) return res.writeHead(404).end();
    res.writeHead(200).end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const site = (served, base, releaseId, archive = build(releaseId)) => {
  const path = `/clients/${releaseId}`;
  served[`${path}/native-release.json`] = JSON.stringify({ releaseId, clientAsar: { archive: 'app.asar', sha256: sha(archive) } });
  served[`${path}/app.asar`] = archive;
  served['/gamedata/clienturls'] = JSON.stringify({ 'html-osx': `${base}${path}/native-release.json` });
};

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-fetch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('an asar unpacks into its folders and refuses entries that leave them', (t) => {
  const dir = temp(t);
  unpackAsar(build('1_a', 'code'), join(dir, 'out'));
  assert.equal(readFileSync(join(dir, 'out', 'habbo-air', 'HabboAirLauncher.app.js'), 'utf8'), 'code');
  const evil = Buffer.from(asar({ xx: '' }).toString('latin1').replace('"xx"', '".."'), 'latin1');
  assert.throws(() => unpackAsar(evil, join(dir, 'evil')), /unsafe entry/);
});

test('a site release is unpacked once; a rebuild replaces it unless the tree is on it', async (t) => {
  const dir = temp(t);
  const served = {};
  const base = await hotel(t, served);
  const lines = [];
  const log = (line) => lines.push(line);
  site(served, base, '7_a');
  assert.deepEqual(await fetchReleases({ into: dir, sites: [base], log }), { releases: [7], failed: [] });
  assert.equal(releaseIdOf(dir, '7'), '7_a');
  await fetchReleases({ into: dir, sites: [base], log });
  assert.equal(lines.filter((l) => l.startsWith('new:')).length, 1);
  site(served, base, '7_b');
  await fetchReleases({ into: dir, sites: [base], keep: new Set(['7']), log });
  assert.equal(releaseIdOf(dir, '7'), '7_a');
  assert.match(lines.at(-1), /serves 7_b; .* keeps 7_a/);
  await fetchReleases({ into: dir, sites: [base], log });
  assert.equal(releaseIdOf(dir, '7'), '7_b');
  assert.match(lines.at(-1), /rebuilt: 7_a -> 7_b/);
});

test('a pinned release comes from its own address and must match its hash', async (t) => {
  const dir = temp(t);
  const served = {};
  const base = await hotel(t, served);
  site(served, base, '9_a');
  const source = `${base}/clients/9_a/native-release.json`;
  await assert.rejects(fetchRelease({ source, sha256: 'f'.repeat(64), into: dir }), /sha256/);
  assert.equal(releaseIdOf(dir, '9'), null);
  assert.equal(await fetchRelease({ source, sha256: sha(build('9_a')), into: dir }), '9_a');
  assert.equal(await fetchRelease({ source, into: dir }), null);
});

test('a site that does not answer is reported, not skipped silently', async (t) => {
  const dir = temp(t);
  const base = await hotel(t, {});
  const lines = [];
  assert.deepEqual(await fetchReleases({ into: dir, sites: [base], log: (l) => lines.push(l) }), { releases: [], failed: [base] });
  assert.deepEqual(await liveReleases([base], (l) => lines.push(l)), {});
  assert.equal(lines.length, 2);
  assert.match(lines[1], /HTTP 404/);
});

test('the command line refuses unknown flags, flags without a value and flags of another command', () => {
  const run = (...args) => spawnSync(process.execPath, [join(here, 'tools.mjs'), ...args], { encoding: 'utf8' });
  for (const args of [['patches', '--bogus'], ['import', '1', '--out', '--names', 'x'], ['verify', '--via', '1'], ['update'], ['nothing']]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /usage: node tools\.mjs/);
  }
});

test('update pins the source and hash of the new release, and drops an old pin when it has none', () => {
  const state = { active: '1', source: 'old', sha256: 'aa', other: 1 };
  assert.deepEqual(pinState(state, 2, { source: 'new', clientAsar: { sha256: 'bb' } }), { active: '2', other: 1, source: 'new', sha256: 'bb' });
  assert.deepEqual(pinState(state, 2, null), { active: '2', other: 1 });
  assert.deepEqual(pinState(state, 2, { releaseId: '2_a' }), { active: '2', other: 1 });
});

const UNREACHABLE = 'http://127.0.0.1:9/native-release.json';

const fetchCommand = (t, pin, site) => {
  const dir = temp(t);
  copyFileSync(join(here, 'tools.mjs'), join(dir, 'tools.mjs'));
  for (const link of ['lib', 'node_modules']) symlinkSync(join(here, link), join(dir, link));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ active: '9', ...pin }));
  const vendor = join(dir, 'vendor');
  const env = { ...process.env, OC_VENDOR: vendor, OC_REPO: join(dir, 'oc') };
  return new Promise((done) => {
    execFile(process.execPath, [join(dir, 'tools.mjs'), 'fetch', site], { env }, (error, stdout, stderr) => done({ vendor, status: error?.code ?? 0, stdout, stderr }));
  });
};

test('fetch takes the pinned release first, then the sites', async (t) => {
  const served = {};
  const base = await hotel(t, served);
  site(served, base, '9_a');
  site(served, base, '7_a');
  const result = await fetchCommand(t, { source: `${base}/clients/9_a/native-release.json`, sha256: sha(build('9_a')) }, base);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.split('\n').filter((l) => l.startsWith('new:')).map((l) => l.split(' ')[1]), ['9_a', '7_a']);
  assert.equal(releaseIdOf(result.vendor, '9'), '9_a');
});

test('a pin that fails is reported, the sites are still read, and fetch exits with 1', async (t) => {
  const served = {};
  const base = await hotel(t, served);
  site(served, base, '9_a');
  const badHash = { source: `${base}/clients/9_a/native-release.json`, sha256: 'f'.repeat(64) };
  for (const pin of [{ source: UNREACHABLE }, badHash]) {
    site(served, base, '7_a');
    const result = await fetchCommand(t, pin, base);
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`pinned ${pin.source}: \\S`));
    assert.match(result.stdout, /new: 7_a/);
    assert.match(result.stderr, /could not read pinned/);
    assert.equal(releaseIdOf(result.vendor, '7'), '7_a');
    assert.equal(releaseIdOf(result.vendor, '9'), null);
  }
});
