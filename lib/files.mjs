import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((f) =>
        statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => join(f, x)) : [f],
      )
    : [];

// Moves files within a folder, also when they trade places.
export function moveFiles(dir, moves) {
  const there = moves.filter(([from]) => existsSync(join(dir, from)));
  for (const [from] of there) renameSync(join(dir, from), join(dir, `${from}.moving`));
  for (const [from, to] of there) {
    mkdirSync(dirname(join(dir, to)), { recursive: true });
    renameSync(join(dir, `${from}.moving`), join(dir, to));
  }
}
