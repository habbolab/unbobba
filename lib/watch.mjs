// What the sites serve that is not taken in yet, as outputs for the watch workflow. It needs no packages.
import { readFileSync } from 'node:fs';
import { liveReleases, newestOf } from './fetch.mjs';
import { majorOf } from './releases.mjs';

const PROTOCOLS = 'https://raw.githubusercontent.com/habbolab/gamedata/main/protocols';

async function publishedProtocol(major) {
  const response = await fetch(`${PROTOCOLS}/${major}.json`, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${response.url}: HTTP ${response.status}`);
  return (await response.json()).release;
}

const { release: active } = JSON.parse(readFileSync(new URL('../state.json', import.meta.url), 'utf8'));
const live = Object.values(await liveReleases(undefined, console.error));
const missing = [];
for (const [major, id] of new Map(live.map((id) => [majorOf(id), id])))
  if ((await publishedProtocol(major)) !== id) missing.push(id);
const newest = newestOf(live, active);
console.log(`protocols=${missing.join(' ')}`);
console.log(`release=${newest === active ? '' : newest}`);
