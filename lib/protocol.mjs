const KINDS = { events: 'incoming', composers: 'outgoing' };
const SUBPROTOCOL = 'habbo-classic';

export function asarFile(asar, path) {
  const headerSize = asar.readUInt32LE(12);
  const header = JSON.parse(asar.subarray(16, 16 + headerSize).toString('utf8'));
  const base = 8 + asar.readUInt32LE(4);
  let node = header;
  for (const part of path.split('/')) {
    node = node.files?.[part];
    if (!node) throw new Error(`asar: ${path} not found`);
  }
  if (node.unpacked || node.link || node.files) throw new Error(`asar: ${path} is not a packed file`);
  const at = base + Number(node.offset);
  return asar.subarray(at, at + node.size);
}

export function readHello(script, releaseId) {
  const at = script.indexOf(`"${releaseId}"`);
  if (at < 0) throw new Error(`the script has no hello for ${releaseId}`);
  const body = script.slice(at, at + 800);
  const spread = /\.\.\.([\w$]+)\]/.exec(body);
  const type = /"(FLASH\d+)"/.exec(script.slice(Math.max(0, at - 300), at))?.[1] ?? null;
  if (!spread) return { type, capabilities: [] };
  const before = script.slice(Math.max(0, at - 20000), at);
  const defs = [...before.matchAll(new RegExp(`(?:^|[^\\w$])${spread[1].replace(/\$/g, '\\$')}=\\[([^\\]]*)\\]`, 'g'))];
  if (!defs.length) throw new Error(`the hello of ${releaseId} sends ${spread[1]}, which has no list before it`);
  return { type, capabilities: JSON.parse(`[${defs[defs.length - 1][1]}]`) };
}

export function readKey(script) {
  const keys = [...new Set([...script.matchAll(/"([0-9A-F]{256,})"/g)].map((m) => m[1]))];
  if (keys.length !== 1) throw new Error(`expected one key in the script, found ${keys.length}`);
  return keys[0];
}

const TABLE = /this\.(events|composers)\[([0-9.e]+)\]\s*=\s*([\w$]+)/g;

export function readTable(script) {
  return [...script.matchAll(TABLE)].map((m) => ({ kind: m[1], id: Number(m[2]), variable: m[3] }));
}

export function releaseProtocol({ script, releaseId, names }) {
  const hello = readHello(script, releaseId);
  const protocol = { format: 1, release: releaseId, subprotocol: SUBPROTOCOL, key: readKey(script), hello: { release: releaseId, type: hello.type, capabilities: hello.capabilities }, events: {}, composers: {} };
  const unnamed = [];
  for (const { kind, id, variable } of readTable(script)) {
    const name = names.classes?.[variable]?.name ?? names.bindings?.[variable] ?? (/^[A-Z]\w{3,}$/.test(variable) ? variable : null);
    if (name) protocol[kind][name] = id;
    else unnamed.push(`${kind} ${variable} (${id})`);
  }
  for (const kind of Object.keys(KINDS)) protocol[kind] = Object.fromEntries(Object.entries(protocol[kind]).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { protocol, unnamed };
}
