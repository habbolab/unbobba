import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PUBLIC_SITE = 'https://www.habbo.com';
const SITES = ['https://sandbox.habbo.com', PUBLIC_SITE];
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36' };
const JSON_TIMEOUT = 30_000;
const ASAR_TIMEOUT = 600_000;
const CLIENT_KEYS = ['html-osx', 'html-windows'];

const get = async (url, timeout) => {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
};
const json = async (url) => (await get(url, JSON_TIMEOUT)).json();
const clientUrls = (site) => json(`${site.replace(/\/$/, '')}/gamedata/clienturls`);

export function unpackAsar(asar, out) {
  const headerSize = asar.readUInt32LE(12);
  const header = JSON.parse(asar.subarray(16, 16 + headerSize).toString('utf8'));
  const base = 8 + asar.readUInt32LE(4);
  const walk = (node, at) => {
    for (const [name, entry] of Object.entries(node.files)) {
      if (name.includes('/') || name === '..' || name === '.') throw new Error(`asar: unsafe entry ${name}`);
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

const manifestOf = (into, major) => join(into, major, 'release-manifest.json');
const known = (into) => (existsSync(into) ? readdirSync(into).filter((d) => /^\d+$/.test(d) && existsSync(manifestOf(into, d))) : []);
export const releaseIdOf = (into, major) => (existsSync(manifestOf(into, major)) ? JSON.parse(readFileSync(manifestOf(into, major), 'utf8')).releaseId : null);

// Unpacks the release a native-release.json describes into <into>/<major>. A rebuild of a major already there
// replaces it, unless the major is in keep (the release the tree is on).
async function take(nativeUrl, into, { log, keep = new Set(), sha256 }) {
  const native = await json(nativeUrl);
  const major = native.releaseId.split('_')[0];
  const have = releaseIdOf(into, major);
  if (have === native.releaseId) return null;
  if (have && keep.has(major)) {
    log(`warning: ${nativeUrl} serves ${native.releaseId}; ${join(into, major)} keeps ${have}, the release the tree is on`);
    return null;
  }
  const expected = sha256 ?? native.clientAsar?.sha256;
  const asarUrl = new URL(native.clientAsar?.archive ?? 'app.asar', nativeUrl).toString();
  const asar = Buffer.from(await (await get(asarUrl, ASAR_TIMEOUT)).arrayBuffer());
  const hash = createHash('sha256').update(asar).digest('hex');
  if (expected && hash !== expected) throw new Error(`${native.releaseId}: sha256 ${hash}, expected ${expected}`);
  const temp = join(into, `.${major}`);
  rmSync(temp, { recursive: true, force: true });
  unpackAsar(asar, temp);
  writeFileSync(join(temp, 'native-release.json'), JSON.stringify({ ...native, source: nativeUrl, fetched: new Date().toISOString() }, null, 1));
  rmSync(join(into, major), { recursive: true, force: true });
  renameSync(temp, join(into, major));
  log(have ? `rebuilt: ${have} -> ${native.releaseId} in ${join(into, major)}` : `new: ${native.releaseId} in ${join(into, major)}`);
  return native.releaseId;
}

export const pinState = (state, active, native) => {
  const { source, sha256, ...rest } = state;
  const pin = native?.source ? { source: native.source, sha256: native.clientAsar?.sha256 } : {};
  return { ...rest, active: String(active), ...pin };
};

export async function fetchRelease({ source, sha256, into, log = () => {} }) {
  mkdirSync(into, { recursive: true });
  return take(source, into, { log, sha256 });
}

export async function liveReleases(sites = SITES, log = () => {}) {
  const live = {};
  for (const site of sites) {
    try {
      const urls = await clientUrls(site);
      live[site] = (await json(urls['html-osx'] ?? urls['html-windows'])).releaseId;
    } catch (error) {
      log(`${site}: ${error.message}`);
    }
  }
  return live;
}

export async function fetchReleases({ into, sites = SITES, keep, log = () => {} }) {
  mkdirSync(into, { recursive: true });
  const failed = [];
  for (const site of sites) {
    try {
      const urls = await clientUrls(site);
      for (const key of CLIENT_KEYS) if (urls[key]) await take(urls[key], into, { log, keep });
    } catch (error) {
      log(`${site}: ${error.message}`);
      failed.push(site);
    }
  }
  return { releases: known(into).map(Number).sort((a, b) => a - b), failed };
}
