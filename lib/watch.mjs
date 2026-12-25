// What the sites serve that is not taken in yet, as outputs for the watch workflow. It needs no packages.
import { readFileSync } from 'node:fs';
import { liveReleases, REGISTRY } from './fetch.mjs';
import { nextRelease } from './queue.mjs';
import { majorOf } from './releases.mjs';

async function json(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

const pullsOf = async (repo) => {
  const headers = process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {};
  const url = `https://api.github.com/repos/habbolab/${repo}/pulls?state=all&per_page=100`;
  const pulls = await json(url, headers);
  if (!pulls) throw new Error(`${url}: not found`);
  return pulls;
};

const { release: active } = JSON.parse(readFileSync(new URL('../state.json', import.meta.url), 'utf8'));
const live = Object.values(await liveReleases(undefined, console.error));
if (!live.length) throw new Error('no site could be read');
const seen = Object.keys((await json(REGISTRY)) ?? {});
const missing = new Set(live.filter((id) => !seen.includes(id)));
for (const [major, id] of new Map(live.map((id) => [majorOf(id), id])))
  if ((await json(new URL(`protocols/${major}.json`, REGISTRY)))?.release !== id) missing.add(id);
const pulls = await Promise.all(['unbobba', 'openclient'].map(pullsOf));
console.log(`protocols=${[...missing].join(' ')}`);
console.log(`release=${nextRelease({ active, seen, live, pulls }) ?? ''}`);
