// An asset bundle (.hab) as a folder: one file per entry, `manifest.xml`, and `bundle.json` with the entries in order.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readHab, writeHab } from './hab.mjs';

const EXTENSION = {
  'image/png': '.png',
  'text/xml': '.xml',
  'text/plain': '.txt',
  'application/json': '.json',
  'sound/mp3': '.mp3',
  'application/x-font-truetype': '.ttf',
  'application/octet-stream': '.bin',
};
const INDEX = 'bundle.json';
const MANIFEST = 'manifest.xml';

export function unpack(buffer, dir) {
  const { meta, entries } = readHab(buffer);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const inFile = typeof meta.manifest === 'string';
  if (inFile) writeFileSync(join(dir, MANIFEST), meta.manifest);
  const rest = inFile ? { ...meta, manifest: null } : meta;
  const used = new Set([INDEX, MANIFEST]);
  const index = entries.map((entry) => {
    const safe = entry.name.replace(/[^\w.$-]/g, '_');
    const typed = safe.match(/^(.+)_(png|xml|txt|json|mp3|ttf|jpg|gif)$/);
    const base = typed ? `${typed[1]}.${typed[2]}` : safe + (EXTENSION[entry.mimeType] ?? '.bin');
    let file = base;
    for (let n = 2; used.has(file.toLowerCase()); n++) file = base.replace(/(\.\w+)$/, `-${n}$1`);
    used.add(file.toLowerCase());
    writeFileSync(join(dir, file), entry.data);
    return { name: entry.name, file, mimeType: entry.mimeType, ...(entry.params ? { params: entry.params } : {}) };
  });
  const lines = index.map((e) => `  ${JSON.stringify(e)}`).join(',\n');
  writeFileSync(join(dir, INDEX), `{\n "meta": ${JSON.stringify(rest)},\n "entries": [\n${lines}\n ]\n}\n`);
  return index.length;
}

export function read(dir) {
  const { meta, entries } = JSON.parse(readFileSync(join(dir, INDEX), 'utf8'));
  if (meta.manifest === null) meta.manifest = readFileSync(join(dir, MANIFEST), 'utf8');
  return {
    meta,
    entries: entries.map((e) => ({
      name: e.name,
      mimeType: e.mimeType,
      data: readFileSync(join(dir, e.file)),
      ...(e.params ? { params: e.params } : {}),
    })),
  };
}

export const pack = (dir) => writeHab(read(dir));

export function sameBundle(buffer, dir) {
  const [a, b] = [readHab(buffer), read(dir)];
  const sorted = (o) => JSON.stringify(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1)));
  if (sorted(a.meta) !== sorted(b.meta)) return 'meta';
  if (a.entries.length !== b.entries.length) return `${a.entries.length} entries, folder has ${b.entries.length}`;
  for (let i = 0; i < a.entries.length; i++) {
    const [x, y] = [a.entries[i], b.entries[i]];
    if (
      x.name !== y.name ||
      x.mimeType !== y.mimeType ||
      JSON.stringify(x.params) !== JSON.stringify(y.params) ||
      !x.data.equals(y.data)
    )
      return `entry ${x.name}`;
  }
  return null;
}
