// A web server that serves releases the way Habbo's sites do.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

export function asar(files) {
  const header = { files: {} };
  const bodies = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/');
    let node = header;
    for (const dir of parts.slice(0, -1)) node = node.files[dir] ??= { files: {} };
    const body = Buffer.from(text);
    node.files[parts.at(-1)] = { size: body.length, offset: String(offset) };
    bodies.push(body);
    offset += body.length;
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4)]);
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + padded.length, 4);
  head.writeUInt32LE(4 + padded.length, 8);
  head.writeUInt32LE(json.length, 12);
  return Buffer.concat([head, padded, ...bodies]);
}

export const build = (releaseId, script = releaseId) =>
  asar({
    'release-manifest.json': JSON.stringify({ releaseId }),
    'habbo-air/HabboAirLauncher.app.js': script,
  });
export const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

export async function hotel(t, served) {
  const server = createServer((req, res) => {
    const body = served[req.url];
    if (body === undefined) return res.writeHead(404).end();
    if (body.location) return res.writeHead(302, body).end();
    res.writeHead(200).end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

export const site = (served, base, releaseId, { archive = build(releaseId), native = {} } = {}) => {
  const path = `/clients/${releaseId}`;
  served[`${path}/native-release.json`] = JSON.stringify({
    releaseId,
    clientAsar: { archive: 'app.asar', sha256: sha(archive) },
    ...native,
  });
  served[`${path}/app.asar`] = archive;
  served['/gamedata/clienturls'] = JSON.stringify({ 'html-osx': `${base}${path}/native-release.json` });
};
