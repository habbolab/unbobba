import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)).map((x) => join(f, x)) : [f])) : []);
