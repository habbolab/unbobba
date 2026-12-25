#!/usr/bin/env node
import { parseArgs } from 'node:util';
import * as commands from './lib/commands.mjs';

const USAGE = `usage: node unbobba.mjs <command>     (works on the openclient checkout in OC_REPO, else ../openclient)

  fetch [<site>...] [--release <id>]         unpack the release state.json pins, every new one the sites serve, and one from
                                             the list in gamedata
  releases <file>                            add the releases in vendor/ to a list, with where to get them
  latest                                     print the newest release any site serves
  update <release|latest> [--via <r>,<r>]    merge a release into src/, or with latest the newest any site serves; names
                                             are carried through each release of --via in turn; exits 2 on conflicts
         [--dry-run]                         leave the result in .data/tree and change nothing
         [--force]                           run on a src/ with uncommitted changes
  verify                                     prove the import of the release is the vendor's program; list what src/ changes
  patches                                    list the patches marked in src/code
  unnamed [--json]                           list what src/code still calls by a name of the vendor's build; exits 1 if any
  names <proposal.json>                      take proposed names into names.json and rename them in src/
  locals <path>... [--as3 <dir>]             name the locals of src/code/<path> that have no name yet, from the code
  locals --take <proposal.json>              take proposed names for locals; exits 2 when one is refused
  import <release> --out <dir> [--names <f>] write a release as an untouched source tree
  protocol <release> [--via <r>,<r>]         write src/protocols/<n>.json: the ids, hello and key a release speaks
  protocols [<dir>]                          write <dir>/<n>.json for every release in vendor/ (default ../gamedata/protocols)

A release is its number (148) or its full id (148_classic-js-d45bb3b9dc94).`;

const text = { type: 'string' };
const flag = { type: 'boolean' };
const COMMANDS = {
  fetch: { run: commands.fetch, most: Infinity, options: { release: text } },
  releases: { run: commands.releases, least: 1 },
  latest: { run: commands.latest },
  update: { run: commands.update, least: 1, options: { via: text, 'dry-run': flag, force: flag } },
  verify: { run: commands.verify },
  patches: { run: commands.patches },
  unnamed: { run: commands.unnamed, options: { json: flag } },
  names: { run: commands.names, least: 1 },
  locals: { run: commands.locals, most: Infinity, options: { as3: text, take: text } },
  import: { run: commands.importTree, least: 1, options: { out: text, names: text } },
  protocol: { run: commands.protocol, least: 1, options: { via: text } },
  protocols: { run: commands.protocols, most: 1 },
};

// Piped into head, the reader leaves first.
process.stdout.on('error', (error) => process.exit(error.code === 'EPIPE' ? 0 : 1));

const [name, ...rest] = process.argv.slice(2);

function read() {
  const command = Object.hasOwn(COMMANDS, name ?? '') ? COMMANDS[name] : null;
  if (!command) throw new commands.UsageError(name ? `there is no command ${name}` : 'give a command');
  const { least = 0, most = least, options = {}, run } = command;
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options, allowPositionals: true });
  } catch (error) {
    throw new commands.UsageError(error.message);
  }
  const { values, positionals } = parsed;
  if (positionals.length < least || positionals.length > most)
    throw new commands.UsageError(`wrong number of arguments for ${name}`);
  return () => run(positionals, values);
}

try {
  await read()();
} catch (error) {
  if (error instanceof commands.UsageError) console.error(`${error.message}\n\n${USAGE}`);
  else console.error(error instanceof commands.Failure ? error.message : error);
  process.exitCode = 1;
}
