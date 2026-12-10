import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SITES = ['https://sandbox.habbo.com', 'https://www.habbo.com'];
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36' };

const json = async (url) => {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};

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

const known = (into) => (existsSync(into) ? readdirSync(into).filter((d) => existsSync(join(into, d, 'release-manifest.json'))) : []);

async function take(nativeUrl, into, log) {
  const native = await json(nativeUrl);
  const major = native.releaseId.split('_')[0];
  if (known(into).includes(major)) return null;
  const asarUrl = new URL(native.clientAsar?.archive ?? 'app.asar', nativeUrl).toString();
  const res = await fetch(asarUrl, { headers: UA });
  if (!res.ok) throw new Error(`${asarUrl}: HTTP ${res.status}`);
  const asar = Buffer.from(await res.arrayBuffer());
  const hash = createHash('sha256').update(asar).digest('hex');
  if (native.clientAsar?.sha256 && hash !== native.clientAsar.sha256) throw new Error(`${native.releaseId}: sha256 ${hash}, native-release.json says ${native.clientAsar.sha256}`);
  const temp = join(into, `.${major}`);
  rmSync(temp, { recursive: true, force: true });
  unpackAsar(asar, temp);
  writeFileSync(join(temp, 'native-release.json'), JSON.stringify({ ...native, source: nativeUrl, fetched: new Date().toISOString() }, null, 1));
  renameSync(temp, join(into, major));
  log(`new: ${native.releaseId} in ${join(into, major)}`);
  return native.releaseId;
}

export async function liveReleases(sites = SITES) {
  const live = {};
  for (const site of sites) {
    try {
      const urls = await json(`${site.replace(/\/$/, '')}/gamedata/clienturls`);
      live[site] = (await json(urls['html-osx'] ?? urls['html-windows'])).releaseId;
    } catch {}
  }
  return live;
}

export async function fetchReleases({ into, sites = SITES, log = () => {} }) {
  mkdirSync(into, { recursive: true });
  for (const site of sites) {
    try {
      const urls = await json(`${site.replace(/\/$/, '')}/gamedata/clienturls`);
      for (const key of ['html-osx', 'html-windows']) if (urls[key]) await take(urls[key], into, log);
    } catch (error) {
      log(`${site}: ${error.message}`);
    }
  }
  return known(into).map(Number).sort((a, b) => a - b);
}
