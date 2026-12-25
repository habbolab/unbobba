import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkReleaseId, listReleases, majorOf, releaseIdOf } from './releases.mjs';

// The sandbox comes first: it runs ahead of the hotels, so of two builds with one number it has the newer one.
const SITES = ['https://sandbox.habbo.com', 'https://www.habbo.com'];
// Every release that was ever served, with where to get it: { <release id>: { source, sha256 } }, oldest first.
export const REGISTRY = 'https://raw.githubusercontent.com/habbolab/gamedata/main/releases.json';
const HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36',
};
const JSON_TIMEOUT = 30_000;
const ASAR_TIMEOUT = 600_000;
const CLIENT_KEYS = ['html-osx', 'html-windows'];

async function get(url, timeout) {
  const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

const json = async (url) => (await get(url, JSON_TIMEOUT)).json();
const clientUrls = (site) => json(`${site.replace(/\/$/, '')}/gamedata/clienturls`);

export function unpackAsar(asar, out) {
  const headerSize = asar.readUInt32LE(12);
  const header = JSON.parse(asar.subarray(16, 16 + headerSize).toString('utf8'));
  const base = 8 + asar.readUInt32LE(4);
  const walk = (node, at) => {
    for (const [name, entry] of Object.entries(node.files)) {
      if (/[/\\]/.test(name) || name === '..' || name === '.') throw new Error(`asar: unsafe entry ${name}`);
      const path = join(at, name);
      if (entry.files) {
        mkdirSync(path, { recursive: true });
        walk(entry, path);
      } else if (!entry.unpacked && !entry.link) {
        const offset = base + Number(entry.offset);
        writeFileSync(path, asar.subarray(offset, offset + entry.size));
      }
    }
  };
  mkdirSync(out, { recursive: true });
  walk(header, out);
}

// The archive a native-release.json describes, from the same host and with the hash it gives.
async function download(native, nativeUrl, sha256) {
  const expected = sha256 ?? native.clientAsar?.sha256;
  if (!expected) throw new Error(`${native.releaseId}: ${nativeUrl} gives no sha256`);
  const url = new URL(native.clientAsar?.archive ?? 'app.asar', nativeUrl);
  const mustBeHere = (address) => {
    if (new URL(address).origin !== new URL(nativeUrl).origin)
      throw new Error(`${native.releaseId}: the archive is on another host, ${new URL(address).origin}`);
  };
  mustBeHere(url);
  const response = await get(url, ASAR_TIMEOUT);
  mustBeHere(response.url);
  const asar = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(asar).digest('hex');
  if (hash !== expected) throw new Error(`${native.releaseId}: sha256 ${hash}, expected ${expected}`);
  return asar;
}

// Unpacks the release at `source`, the address of its native-release.json, into <into>/<release id>. Gives the id.
export async function fetchRelease({ source, release, sha256, into, log = () => {} }) {
  const native = await json(source);
  const id = checkReleaseId(native.releaseId);
  if (release && id !== release) throw new Error(`${source} serves ${id}, not ${release}`);
  const target = join(into, id);
  if (existsSync(target)) return id;
  const asar = await download(native, source, sha256);
  const temporary = join(into, `.${id}`);
  rmSync(temporary, { recursive: true, force: true });
  unpackAsar(asar, temporary);
  if (releaseIdOf(temporary) !== id) throw new Error(`${id}: its archive holds ${releaseIdOf(temporary)}`);
  const stamped = { ...native, source, fetched: new Date().toISOString() };
  writeFileSync(join(temporary, 'native-release.json'), JSON.stringify(stamped, null, 1));
  renameSync(temporary, target);
  log(`new: ${id}`);
  return id;
}

// Runs a task for every site; what fails is logged and listed.
async function eachSite(sites, log, task) {
  const failed = [];
  for (const site of sites) {
    try {
      await task(site, await clientUrls(site));
    } catch (error) {
      log(`${site}: ${error.message}`);
      failed.push(site);
    }
  }
  return failed;
}

// The release id every site serves now.
export async function liveReleases(sites = SITES, log = () => {}) {
  const live = {};
  await eachSite(sites, log, async (site, urls) => {
    const key = CLIENT_KEYS.find((each) => urls[each]);
    live[site] = checkReleaseId((await json(urls[key])).releaseId);
  });
  return live;
}

// The release with the highest number, the first of equals, unless the active one is newer than all of them.
export function newestOf(live, active) {
  if (!live.length) throw new Error('no site could be read');
  const newest = live.reduce((best, id) => (Number(majorOf(id)) > Number(majorOf(best)) ? id : best));
  return Number(majorOf(newest)) < Number(majorOf(active)) ? active : newest;
}

// Fetches a release no site may serve any more, by its entry in the list of releases.
export async function fetchListed({ release, list = REGISTRY, into, log }) {
  const entry = (await json(list))[release];
  if (!entry) throw new Error(`${release} is not in ${list}`);
  return fetchRelease({ ...entry, release, into, log });
}

export async function fetchReleases({ into, sites = SITES, log = () => {} }) {
  mkdirSync(into, { recursive: true });
  const failed = await eachSite(sites, log, async (site, urls) => {
    for (const key of CLIENT_KEYS) if (urls[key]) await fetchRelease({ source: urls[key], into, log });
  });
  return { releases: listReleases(into), failed };
}
