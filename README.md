# unbobba

Habbo scrambles its client; this makes it readable again.

unbobba turns Habbo's bundled HTML5 client into the source of [openclient](https://github.com/habbolab/openclient),
proves that source compiles back to the vendor's program, and moves it to every new Habbo release with all its names
and patches. It also writes the protocol files that [gamedata](https://github.com/habbolab/gamedata) publishes.

There is no Habbo code in this repository. Releases are downloaded into `vendor/`, which git ignores.

## Setup

You need Node 22 or newer, git, and an openclient checkout next to this one.

```sh
git clone https://github.com/habbolab/openclient
git clone https://github.com/habbolab/unbobba
cd unbobba
npm ci
node unbobba.mjs fetch
node unbobba.mjs verify
```

| Variable           | Default              | What it is                                               |
| ------------------ | -------------------- | -------------------------------------------------------- |
| `OC_REPO`          | `../openclient`      | the openclient checkout whose `src/` is read and written |
| `OC_VENDOR`        | `vendor`             | where releases are unpacked, one folder per build        |
| `UNBOBBA_RELEASES` | the list in gamedata | where `fetch --release` looks a release up               |
| `UNBOBBA_RELEASES` | the list in gamedata | where `fetch --release` looks a release up               |
| `UNBOBBA_HOME`     | this folder          | where `names.json`, `state.json` and `.data/` are        |

## How it works

**Unscramble.** Habbo's build hides strings in tables, moves operations into objects with random keys, cuts functions
into shuffled switch cases, copies its name helper into many modules and salts some error texts, all different every
release. That is taken out first, so neither the source nor a diff shows it. The code is only read, never run.

**Name.** Every variable, class and member goes by its name in `names.json`. `unnamed` lists what has none.

**Prove.** `verify` imports the release with those names, compiles it back and compares it with the unscrambled
bundle. It then lists where `src/` differs from that import, which should be openclient's own files and patches.

**Carry.** `update` lines the old and the new bundle up. Code that did not change gives its names. Where several
pieces look the same, the names already known in them and their uses tell which is which; what stays unclear gets no
name and is reported. In code that changed, a member keeps its name only when it is still used the same way, and a local only when most of its uses
line up. What finds no match is new and shows as `unnamed`, so a diff between two releases holds what Habbo changed
and no renames.

## Commands

| Command                                                  | What it does                                                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fetch [<site>...] [--release <id>]`                     | unpacks the release `state.json` pins, every new one the sites serve, and one from the list in gamedata; exits with 1 when one could not be read |
| `releases <file>`                                        | adds the releases in `vendor/` to such a list                                                                                                    |
| `latest`                                                 | prints the newest release any site serves                                                                                                        |
| `update <release> [--via <a>,<b>] [--dry-run] [--force]` | moves `src/`, `names.json` and `state.json` to a release, or to the newest with `latest`; exits with 2 on conflicts                              |
| `verify`                                                 | proves the import of the active release, and lists what `src/` changes against it                                                                |
| `patches`                                                | lists the patches marked in `src/code`                                                                                                           |
| `unnamed [--json]`                                       | lists what `src/code` still calls by a name of the vendor's build; exits with 1 when there is any                                                |
| `names <proposal.json>`                                  | takes names for classes, members, functions and top-level variables, and renames them in `src/`                                                  |
| `locals <path>...`                                       | names the locals in a file or folder of `src/code` that have no name yet, from the code itself                                                   |
| `locals --take <proposal.json>`                          | takes names for locals; exits with 2 when one is refused, with the reason                                                                        |
| `import <release> --out <dir> [--names <file>]`          | writes a release as an untouched source tree                                                                                                     |
| `protocol <release> [--via <a>,<b>]`                     | writes `src/protocols/<n>.json`                                                                                                                  |
| `protocols [<dir>]`                                      | writes `<n>.json` for every release in `vendor/`, into `../gamedata/protocols` unless told otherwise                                             |

Run them as `node unbobba.mjs <command>`. A release is its number (`148`) or its full id
(`148_classic-js-d45bb3b9dc94`); the number stands for the build fetched last. Every download must come from the host
that describes it and match the sha256 given there.

`locals` also takes `--as3 <dir>`, a folder of decompiled sources of the old ActionScript client, to name parameters
after their types there.

`update` merges into a copy and puts that in place of `src/` when it is done, so a failed run changes nothing. It
refuses to run on uncommitted changes, because only git can undo it:
`git restore src && git clean -fd src` in openclient, and `git restore names.json state.json` here.

## Giving names

`names` reads this. Give a class by the name it is shown as or by its variable in the bundle, everything else by the
hash it is shown as.

```json
{
  "classes": {
    "_i13a16cf3c55209": { "name": "SwitchAvatarMessageComposer", "dir": "game/communication/messages/outgoing/avatar" }
  },
  "members": { "_r5c4035139c041f": "_currentAvatarId" },
  "ids": { "_icd8a08beaeefc6": "updateScrollbarVisibility" },
  "privates": { "SocketConnection": { "e": "socket" } }
}
```

A name that is taken gets an underscore, and one that is settled stays unless the proposal has `"replace": true`.
Whatever is not taken is listed.

`locals --take` reads a list. `unnamed --json` gives each local with the first four fields; a line is that of the declaration, and
moves when names are taken, so put all names for a file in one proposal.

```json
[
  {
    "file": "game/room/RoomEngine.js",
    "function": "RoomEngine.getRoomId",
    "line": 612,
    "old": "t",
    "new": "separatorIndex"
  }
]
```

## A new Habbo release

The `watch` workflow looks at the sandbox and the hotels every ten minutes, or when GitHub gets to it. It starts
`protocols` for a build that is new, and `update` for the next build after the one in `state.json`. The sandbox gets a
release first; openclient speaks each hotel's own release with a protocol file, so it can be ahead of them.

`update` opens a pull request here and one in openclient, both from the branch `habbo-<release id>`. The one here lists
what changed, what to look at and, when nothing has to be settled, how much has no name yet. The one in openclient links
to it.

There is one update at a time, in the order of the releases, so each shows what one release changed. A release that
comes out in the meantime waits in the [list in gamedata](https://github.com/habbolab/gamedata/blob/main/releases.json),
also when no site serves it any more, and starts when the one before it is on `main`. Closing a pull request without
merging it leaves that release out.

To finish them:

1. Check out the branch in both repositories, and run `npm ci` and `node unbobba.mjs fetch` here.
2. Settle what is marked, when the pull request has the label `conflicts`: files are marked like a git merge, and
   names are in the report. Then run `node unbobba.mjs locals <file>` for each to put its local names back.
3. Give names until `node unbobba.mjs unnamed` says `0 without a name`. Look at the notes in the report too: they
   list locals that hold another value now.
4. Run `node unbobba.mjs verify` here, and `npm test` and `npm run build` in openclient.
5. Put your work into the commit that is there, with yourself as co-author, and push both branches:

   ```sh
   git add -A
   git commit --amend -m "Update to Habbo <n>" -m "Co-authored-by: <name> <<email>>"
   git push --force-with-lease
   ```

6. When the checks of both pass, move `main` to that commit with `git push origin HEAD:main`, in openclient first and
   then here, which starts the next update. That closes the pull requests as merged, leaves one commit in openclient
   with exactly what is new, and starts its release. When `main` has moved on, run `git rebase origin/main` and push
   the branch again first.

By hand it is the same, starting with `node unbobba.mjs fetch` and `node unbobba.mjs update latest`. When releases
were skipped, fetch those too and name them with `--via`: names carry better one release at a time.

## Files

| File                                                    | What is in it                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `unbobba.mjs`                                           | the command line                                                                        |
| `lib/commands.mjs`                                      | the commands                                                                            |
| `lib/decode.mjs`, `lib/unscramble.mjs`                  | taking out what the build scrambles                                                     |
| `lib/units.mjs`, `lib/import.mjs`, `lib/render.mjs`     | the bundle into one readable file per class or module                                   |
| `lib/compile.mjs`, `lib/verify.mjs`                     | back into one program, and the comparison                                               |
| `lib/align.mjs`, `lib/alike.mjs`, `lib/carry.mjs`       | lining up two builds, and moving names between them                                     |
| `lib/merge.mjs`, `lib/update.mjs`                       | merging a new release into the source                                                   |
| `lib/scope.mjs`, `lib/locals.mjs`, `lib/localrules.mjs` | local variables: safe renames, stored names, and names from the code                    |
| `lib/web-names.json`                                    | names the browser has itself, collected in Chrome; nothing is renamed to one of them    |
| `state.json`                                            | the release `src/` is on, with its address on Habbo's CDN and the sha256 of its archive |
| `names.json`                                            | the names, for that release                                                             |

`names.json` holds one map per kind, from the vendor's name to openclient's:

| Key        | Vendor name                                                | Example                                                               |
| ---------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `release`  | the release the names belong to                            | `148_classic-js-d45bb3b9dc94`                                         |
| `classes`  | a top-level variable, to its name and folder in `src/code` | `"$0e": {"name": "NewNavigatorPreferencesParser", "dir": "game/..."}` |
| `bindings` | a top-level variable that needs no folder                  | `"U": "__esm"`                                                        |
| `members`  | a hashed member                                            | `"_r0003c7e81d7275": "hasBlockingWindow"`                             |
| `ids`      | the hashed id of a class or function                       | `"_i001783fa47ae08": "SubmitRoomToCompetitionMessageComposer"`        |
| `privates` | the private fields of a class                              | `"Ict": {"e": "socketDataListeners"}`                                 |
| `locals`   | locals, by file, function and `<position>:<vendor name>`   | `"game/x/Y.js": {"Y.parse": {"0:e": "wrapper"}}`                      |

## Workflows

| Workflow    | When                                   | What it does                                                                                                   |
| ----------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `check`     | every push and pull request            | formatting and tests                                                                                           |
| `watch`     | every ten minutes, and after an update | starts the two below when a site serves something new; `update` only when the variable `AUTO_UPDATE` is `true` |
| `protocols` | started by `watch`, or by hand         | protocol files into gamedata                                                                                   |
| `update`    | started by `watch`, or by hand         | the pull requests described above                                                                              |

`protocols` and `update` push as a GitHub App that may write code and pull requests: its client id is the variable
`BOT_CLIENT_ID`, its private key the secret `BOT_KEY`.

## License

[MIT](LICENSE). Habbo and its client belong to Sulake; this repository holds none of it.
