// The vendor releases on disk: one folder per build, named by its full release id (148_classic-js-d45bb3b9dc94).
// Habbo may serve another build under the same number, so the number alone does not say which one a folder holds.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const RELEASE_ID = /^\d+_[\w-]+$/;
const MANIFEST = 'release-manifest.json';
const NATIVE = 'native-release.json';

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);

export const majorOf = (releaseId) => releaseId.split('_')[0];
export const releaseIdOf = (dir) => readJson(join(dir, MANIFEST))?.releaseId ?? null;
export const nativeOf = (dir) => readJson(join(dir, NATIVE));

export function checkReleaseId(id) {
  if (typeof id !== 'string' || !RELEASE_ID.test(id)) throw new Error(`${JSON.stringify(id)} is not a release id`);
  return id;
}

const age = (root, id) => Date.parse(nativeOf(join(root, id))?.fetched ?? 0);

// The ids of the releases in a folder, by number and then by when they were fetched.
export function listReleases(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((id) => RELEASE_ID.test(id) && releaseIdOf(join(root, id)) === id)
    .sort((a, b) => majorOf(a) - majorOf(b) || age(root, a) - age(root, b));
}

// The folder of a release given by its id, or by its number: the build fetched last.
export function findRelease(root, wanted) {
  const id = listReleases(root).findLast((each) => each === wanted || majorOf(each) === wanted);
  return id ? join(root, id) : null;
}
