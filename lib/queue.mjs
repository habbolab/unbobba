// Which release is next. Releases are taken in one at a time and in order, so every update shows one release's changes.
import { majorOf } from './releases.mjs';

const BRANCH = 'habbo-';

const releaseOf = (pull) => pull.head.ref.slice(BRANCH.length);

// `seen` are the ids ever served, oldest first, `live` those served now, and `pulls` the pull requests of each
// repository. Of several builds with one number it is the one seen last. A pull request that was closed without being
// merged says to leave that build out. Gives null when there is nothing to do, or an update is still open.
export function nextRelease({ active, seen, live, pulls }) {
  const updates = pulls.map((list) => list.filter((pull) => pull.head.ref.startsWith(BRANCH)));
  const open = updates.flat().find((pull) => pull.state === 'open');
  if (open)
    return updates.every((list) => list.some((pull) => releaseOf(pull) === releaseOf(open))) ? null : releaseOf(open);
  const declined = new Set(
    updates
      .flat()
      .filter((pull) => !pull.merged_at)
      .map(releaseOf),
  );
  const number = (id) => Number(majorOf(id));
  const wanted = [...new Set([...seen, ...live])].filter((id) => !declined.has(id));
  const newer = wanted.filter((id) => number(id) > number(active));
  if (newer.length) {
    const lowest = Math.min(...newer.map(number));
    return newer.findLast((id) => number(id) === lowest);
  }
  const rebuilt = live.find((id) => number(id) === number(active));
  return rebuilt && rebuilt !== active && !declined.has(rebuilt) ? rebuilt : null;
}
