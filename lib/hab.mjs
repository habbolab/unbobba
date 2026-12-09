import { deflateSync, inflateSync } from 'node:zlib';

const MAGIC = 'HAB\0';
const HEADER = 20;

export function readHab(buf) {
  if (buf.length < HEADER || buf.toString('latin1', 0, 4) !== MAGIC) throw new Error('not a .hab bundle');
  const version = buf.readUInt16LE(4), flags = buf.readUInt16LE(6);
  if (version !== 1 || flags !== 1) throw new Error(`unsupported .hab version ${version} flags ${flags}`);
  const packed = buf.readUInt32LE(8), indexLength = buf.readUInt32LE(12), payloadLength = buf.readUInt32LE(16);
  if (HEADER + packed + payloadLength !== buf.length) throw new Error('.hab length does not match its header');
  const raw = inflateSync(buf.subarray(HEADER, HEADER + packed));
  if (raw.length !== indexLength) throw new Error('.hab index length does not match its header');
  const { entries, ...meta } = JSON.parse(raw.toString('utf8'));
  const payload = buf.subarray(HEADER + packed);
  return {
    meta,
    entries: entries.map((e) => {
      const stored = payload.subarray(e.offset, e.offset + e.storedLength);
      const data = e.compression === 'deflate' ? inflateSync(stored) : Buffer.from(stored);
      if (data.length !== e.originalLength) throw new Error(`.hab entry ${e.name}: length does not match the index`);
      return { name: e.name, mimeType: e.mimeType, data, ...(e.params ? { params: e.params } : {}) };
    }),
  };
}

export function writeHab({ meta, entries }) {
  const stored = [];
  let offset = 0;
  const index = entries.map((e) => {
    const packed = deflateSync(e.data);
    const deflate = packed.length < e.data.length;
    const body = deflate ? packed : e.data;
    stored.push(body);
    const row = { name: e.name, mimeType: e.mimeType, offset, storedLength: body.length, originalLength: e.data.length,
      compression: deflate ? 'deflate' : 'none', ...(e.params ? { params: e.params } : {}) };
    offset += body.length;
    return row;
  });
  const json = Buffer.from(JSON.stringify({ format: 'hab', version: 1, ...meta, entries: index }), 'utf8');
  const packedIndex = deflateSync(json);
  const head = Buffer.alloc(HEADER);
  head.write(MAGIC, 0, 'latin1');
  head.writeUInt16LE(1, 4);
  head.writeUInt16LE(1, 6);
  head.writeUInt32LE(packedIndex.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(offset, 16);
  return Buffer.concat([head, packedIndex, ...stored]);
}

export function pngSize(buf) {
  if (buf.toString('latin1', 1, 4) !== 'PNG') throw new Error('not a PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
