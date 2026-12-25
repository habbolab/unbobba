import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk } from '../lib/files.mjs';
import { importRelease } from '../lib/release.mjs';
import { listReleases } from '../lib/releases.mjs';
import { NAMES, NEW, bundle, release, scratch } from './helpers.mjs';
import { build, hotel, sha, site } from './hotel.mjs';

const CLI = fileURLToPath(new URL('../unbobba.mjs', import.meta.url));

// The command line on a home of its own, with a source tree on release 1 and release 2 to move to.
async function setUp(t, state = { release: '1_test' }) {
  const dir = scratch(t);
  const [home, repo, vendor] = [join(dir, 'home'), join(dir, 'oc'), join(dir, 'vendor')];
  mkdirSync(home);
  writeFileSync(join(home, '.gitignore'), '.data/\n');
  writeFileSync(join(home, 'state.json'), JSON.stringify(state));
  writeFileSync(join(home, 'names.json'), JSON.stringify(NAMES));
  const first = release(join(vendor, '1_test'), bundle());
  release(join(vendor, '2_test'), bundle({ ...NEW, extra: 'reset(){this._rbbbbbbbbbbbbb1=0}' }), '2_test');
  await importRelease({ release: first, names: NAMES, out: join(repo, 'src') });
  const git = (cwd, ...args) =>
    spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@localhost', ...args], { cwd, encoding: 'utf8' });
  for (const cwd of [home, repo])
    for (const args of [
      ['init', '-q'],
      ['add', '.'],
      ['commit', '-qm', 'start'],
    ])
      git(cwd, ...args);
  const env = { ...process.env, UNBOBBA_HOME: home, OC_REPO: repo, OC_VENDOR: vendor };
  const unbobba = (...args) =>
    new Promise((done) => {
      execFile(process.execPath, [CLI, ...args], { env }, (error, stdout, stderr) =>
        done({ status: error?.code ?? 0, stdout, stderr }),
      );
    });
  const everything = () =>
    Object.fromEntries(
      [
        ['home', home],
        ['repo', repo],
      ].flatMap(([name, root]) =>
        walk(root)
          .filter((file) => !/^\.(git|data)\//.test(file))
          .map((file) => [join(name, file), readFileSync(join(root, file), 'base64')]),
      ),
    );
  return {
    home,
    repo,
    vendor,
    unbobba,
    everything,
    state: () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')),
    counter: join(repo, 'src', 'code', 'game/util/Counter.js'),
  };
}

test('the command line refuses what it does not know and says how it is used', async (t) => {
  const { unbobba } = await setUp(t);
  const wrong = [
    [],
    ['nothing'],
    ['toString'],
    ['patches', '--bogus'],
    ['import', '1', '--out', '--names', 'x'],
    ['verify', '--via', '1'],
    ['update'],
    ['import', '1'],
    ['locals'],
  ];
  for (const args of wrong) {
    const result = await unbobba(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /usage: node unbobba\.mjs/);
  }
});

test('commands that need a source tree say so when there is none', async (t) => {
  const { repo, unbobba } = await setUp(t);
  rmSync(join(repo, 'src'), { recursive: true });
  for (const command of ['patches', 'unnamed', 'verify']) {
    const result = await unbobba(command);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /has no source: clone openclient there/);
  }
});

test('update refuses uncommitted changes unless forced, and a dry run changes nothing', async (t) => {
  const { home, unbobba, everything, counter } = await setUp(t);
  writeFileSync(counter, readFileSync(counter, 'utf8') + '// ours\n');
  const refused = await unbobba('update', '2');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /commit first[\s\S]*src\/code\/game\/util\/Counter\.js/);
  const kept = everything();
  const dry = await unbobba('update', '2', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run: the merged tree is in/);
  assert.deepEqual(everything(), kept);
  assert.match(readFileSync(join(home, '.data', 'tree', 'code', 'game/util/Counter.js'), 'utf8'), /reset\(\)/);
  const forced = await unbobba('update', '2', '--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(readFileSync(counter, 'utf8'), /reset\(\)[\s\S]*\/\/ ours/);
});

test('an update that fails leaves everything as it was', async (t) => {
  const { unbobba, everything, vendor } = await setUp(t);
  const kept = everything();
  release(join(vendor, '3_test'), 'this is ( not a bundle', '3_test');
  assert.equal((await unbobba('update', '3')).status, 1);
  assert.deepEqual(everything(), kept);
});

test('update pins the new release with its source and hash, and none when it has none', async (t) => {
  const { vendor, unbobba, state } = await setUp(t, { release: '1_test', source: 'old', sha256: 'aa' });
  const native = { releaseId: '2_test', source: 'https://cdn/2/native-release.json', clientAsar: { sha256: 'bb' } };
  writeFileSync(join(vendor, '2_test', 'native-release.json'), JSON.stringify(native));
  assert.equal((await unbobba('update', '2')).status, 0);
  assert.deepEqual(state(), { release: '2_test', source: native.source, sha256: 'bb' });
  const back = await unbobba('update', '1', '--force');
  assert.match(back.stdout, /has no native-release\.json/);
  assert.deepEqual(state(), { release: '1_test' });
});

test('names.json and state.json on different releases stop every command', async (t) => {
  const { unbobba } = await setUp(t, { release: '2_test' });
  const result = await unbobba('verify');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /state\.json is on 2_test and names\.json on 1_test/);
});

test('fetch takes the pinned release and the sites, and exits with 1 when one of them fails', async (t) => {
  const served = {};
  const base = await hotel(t, served);
  site(served, base, '9_a');
  site(served, base, '7_a');
  const source = `${base}/clients/9_a/native-release.json`;
  const good = await setUp(t, { release: '9_a', source, sha256: sha(build('9_a')) });
  const result = await good.unbobba('fetch', base);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    result.stdout.split('\n').filter((line) => line.startsWith('new:')),
    ['new: 9_a', 'new: 7_a'],
  );
  for (const pin of [{ source: 'http://127.0.0.1:9/native-release.json' }, { source, sha256: 'f'.repeat(64) }]) {
    const bad = await setUp(t, { release: '9_a', ...pin });
    const failed = await bad.unbobba('fetch', base);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /could not read pinned/);
    assert.deepEqual(listReleases(bad.vendor), ['1_test', '2_test', '7_a']);
  }
});

test('a release no site serves any more is fetched from the list of releases', async (t) => {
  const served = {};
  const base = await hotel(t, served);
  site(served, base, '8_a');
  process.env.UNBOBBA_RELEASES = `${base}/releases.json`;
  t.after(() => delete process.env.UNBOBBA_RELEASES);
  const { home, unbobba, vendor } = await setUp(t);
  assert.equal((await unbobba('fetch', base)).status, 0);
  const list = join(home, 'releases.json');
  assert.match((await unbobba('releases', list)).stdout, /added: 8_a/);
  const entry = { source: `${base}/clients/8_a/native-release.json`, sha256: sha(build('8_a')) };
  assert.deepEqual(JSON.parse(readFileSync(list, 'utf8')), { '8_a': entry });
  served['/releases.json'] = readFileSync(list, 'utf8');
  site(served, base, '9_a');
  rmSync(join(vendor, '8_a'), { recursive: true });
  assert.equal((await unbobba('fetch', base, '--release', '8_a')).status, 0);
  assert.ok(listReleases(vendor).includes('8_a'));
  assert.match((await unbobba('fetch', base, '--release', '7_a')).stderr, /7_a is not in/);
});
