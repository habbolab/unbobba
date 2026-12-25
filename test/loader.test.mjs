import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readHab, writeHab } from '../lib/hab.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const generated = join(here, 'vendor', JSON.parse(readFileSync(join(here, 'state.json'), 'utf8')).release, 'generated');

function handMade() {
  const text = Buffer.from('<x>'.repeat(200));
  const noise = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 97 + 13) & 0xff));
  const packed = deflateSync(text);
  const index = {
    format: 'hab',
    version: 1,
    name: 'Sample',
    manifest: '<library/>',
    entries: [
      {
        name: 'a_xml',
        mimeType: 'text/xml',
        offset: 0,
        storedLength: packed.length,
        originalLength: text.length,
        compression: 'deflate',
      },
      {
        name: 'b_bin',
        mimeType: 'application/octet-stream',
        offset: packed.length,
        storedLength: noise.length,
        originalLength: noise.length,
        compression: 'none',
        params: { source: 'b.bin' },
      },
    ],
  };
  const json = Buffer.from(JSON.stringify(index));
  const head = Buffer.alloc(20);
  head.write('HAB\0', 0, 'latin1');
  head.writeUInt16LE(1, 4);
  head.writeUInt16LE(1, 6);
  head.writeUInt32LE(deflateSync(json).length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(packed.length + noise.length, 16);
  return { bytes: Buffer.concat([head, deflateSync(json), packed, noise]), text, noise };
}

test('a bundle reads into its metadata and entries and writes back byte for byte', () => {
  const { bytes, text, noise } = handMade();
  const bundle = readHab(bytes);
  assert.deepEqual(bundle.meta, { format: 'hab', version: 1, name: 'Sample', manifest: '<library/>' });
  assert.deepEqual(
    bundle.entries.map((e) => e.name),
    ['a_xml', 'b_bin'],
  );
  assert.deepEqual(bundle.entries[0].data, text);
  assert.deepEqual(bundle.entries[1].data, noise);
  assert.deepEqual(bundle.entries[1].params, { source: 'b.bin' });
  assert.deepEqual(writeHab(bundle), bytes);
});

test('a replaced entry moves the offsets after it and reads back', () => {
  const bundle = readHab(handMade().bytes);
  bundle.entries[0].data = Buffer.from('short');
  const again = readHab(writeHab(bundle));
  assert.equal(again.entries[0].data.toString(), 'short');
  assert.deepEqual(again.entries[1].data, handMade().noise);
});

test('a broken bundle is refused', () => {
  const { bytes } = handMade();
  assert.throws(() => readHab(Buffer.from('nope')), /not a \.hab/);
  assert.throws(() => readHab(bytes.subarray(0, bytes.length - 1)), /length/);
});

test(
  'every source bundle round-trips with the same metadata and entries',
  { skip: !existsSync(generated) && 'no source release unpacked' },
  () => {
    for (const f of readdirSync(generated).filter((n) => n.endsWith('.hab'))) {
      const read = readHab(readFileSync(join(generated, f)));
      assert.deepEqual(readHab(writeHab(read)), read, f);
    }
  },
);
