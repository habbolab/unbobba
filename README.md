# unbobba

Habbo scrambles its client; this makes it readable again.

The tools behind [openclient](https://github.com/habbolab/openclient). They turn Habbo's bundled HTML5 client into
openclient's readable source tree, prove that tree compiles back to the vendor's program, carry the source and its
names to each new Habbo release, and write the protocol files the [gamedata
copy](https://github.com/habbolab/gamedata) publishes.

Nothing from Habbo is in this repository. Vendor releases are downloaded into `vendor/`, which git ignores.

## How it works

**Unscramble.** Habbo's build hides strings in tables, moves operations into objects with random keys, cuts functions
into shuffled switch cases, copies its name helper into many modules and salts some error texts, all different every
release. `lib/decode.mjs` and `lib/unscramble.mjs` take that out first, so neither the source nor a diff shows it.

**Name.** A variable, member or class goes by the name in `names.json`. `unnamed` lists everything that has none.

**Prove.** `verify` imports the release with those names, compiles it back and compares it with the unscrambled bundle.

**Carry.** `update` lines the old and the new bundle up. A class or function that did not change gives its names for
certain. In code that changed, a member keeps its name only when it is still used the same way, and a local only when
most of its uses line up. What finds no match is new and shows as `unnamed`, so a diff between two releases holds what
Habbo changed and no renames.

## Setup

You need Node 22 or newer and git.

```sh
npm ci
npm test
node tools.mjs fetch
```

The tools work on an openclient checkout next to this one (`../openclient`). Two environment variables change that:

| Variable | Default | What it is |
|---|---|---|
| `OC_REPO` | `../openclient` | the openclient checkout whose `src/` the tools read and write |
| `OC_VENDOR` | `vendor` | where vendor releases are unpacked, one folder per release |

## Files

| File | What is in it |
|---|---|
| `tools.mjs` | the command line |
| `lib/` | unscramble, import, compile, verify, update, protocol and fetch |
| `state.json` | the release `src/` is on: `active` (its major number), `source` (its `native-release.json` on Habbo's CDN) and `sha256` (of its `app.asar`) |
| `names.json` | the names `src/` uses instead of the vendor's, for the active release |
| `vendor/<n>/` | release `<n>` as unpacked from its `app.asar`: `release-manifest.json`, `native-release.json`, `habbo-air/HabboAirLauncher.app.js`, `generated/*.hab` and `local_include/*.hab` |
| `.data/` | scratch space: the pristine import, update work and dry runs |
| `icons.mjs` | draws the icons of the built-in and store extensions from client assets |
| `live-check.md` | the manual check before a release of openclient |

`names.json` holds one map per namespace, each from the vendor's name to openclient's:

| Key | Vendor name | Example |
|---|---|---|
| `release` | the full release id the names belong to | `147_classic-js-0922c19fdb53` |
| `classes` | a top-level class variable, to its name and folder in `src/code` | `"$0e": {"name": "NewNavigatorPreferencesParser", "dir": "game/..."}` |
| `bindings` | any other top-level variable | `"U": "__esm"` |
| `members` | a hashed member name `_r…` | `"_r0003c7e81d7275": "hasBlockingWindow"` |
| `ids` | a hashed class id `_i…` | `"_i001783fa47ae08": "SubmitRoomToCompetitionMessageComposer"` |
| `privates` | the `#private` fields of a class | `"Ict": {"e": "socketDataListeners"}` |
| `locals` | local variables, by file, enclosing function and `<position>:<vendor name>` | `"game/x/Y.js": {"Y.parse": {"0:e": "wrapper"}}` |

## Commands

| Command | What it does |
|---|---|
| `node tools.mjs verify` | imports the active release, proves it compiles back to the vendor's program and bundles, and lists what `src/` changes against it |
| `node tools.mjs patches` | lists the patches marked in `src/code` |
| `node tools.mjs update <n> [--via <a>,<b>] [--dry-run] [--force]` | moves `src/`, `names.json` and `state.json` to release `<n>`, or with `latest` to the newest any site serves; exits with 2 on conflicts |
| `node tools.mjs import <n> --out <dir> [--names <file>]` | writes release `<n>` as an untouched source tree |
| `node tools.mjs names <proposal.json>` | takes proposed names into `names.json` and renames them in `src/` |
| `node tools.mjs locals <path>… [--as3 <dir>]` | names the locals in `src/code/<path>` that have no name yet, from the code itself |
| `node tools.mjs locals --take <proposal.json>` | takes proposed names `[{file, function, line, old, new}]` and refuses unsafe ones with the reason |
| `node tools.mjs unnamed [--json]` | lists what `src/code` still calls by a name of the vendor's build; exits with 1 when there is any |
| `node tools.mjs fetch [<site>…]` | unpacks the release `state.json` pins, then every new release the sites serve |
| `node tools.mjs protocol <n> [--via <a>,<b>]` | writes `src/protocols/<n>.json` for release `<n>` |
| `node tools.mjs protocols [<dir>]` | writes `<dir>/<n>.json` for the active release, every release a hotel runs and every release in `vendor/` |

`fetch` reads `https://sandbox.habbo.com` and `https://www.habbo.com` unless given sites. It checks every archive
against the sha256 its `native-release.json` gives, and exits with 1 when a site could not be read. A new build of a
major number already in `vendor/` replaces it, except for the active release: `src/` is on that exact build, so it
stays and `fetch` prints a warning.

`update` refuses to run on uncommitted changes in `src/`, `names.json` or `state.json`, because it rewrites them in
place and git is the only undo. `--dry-run` merges into a copy in `.data/dry-run` and changes nothing; `--force`
runs anyway.

## A new Habbo release

1. Fetch it: `node tools.mjs fetch`. It lands in `vendor/<n>`.
2. Commit or stash everything in openclient's `src/` and in this repository.
3. Try the merge: `node tools.mjs update <n> --dry-run`. Read the notes and conflicts; the merged tree is in
   `.data/dry-run`.
4. If releases were skipped since the active one, fetch them too and carry the names through them:
   `--via <a>,<b>`. Names carry better one release at a time.
5. Run it: `node tools.mjs update <n>`. This merges every file three ways (the old release, `src/`, the new
   release), writes `names.json`, and points `state.json` at release `<n>` and its source on Habbo's CDN.
6. Settle each `CONFLICT` by hand. Conflicts in files are marked like a git merge; name conflicts are listed.
   If the vendor changed its start page, see whether `src/index.html` must follow.
7. Check the patches are all still there: `node tools.mjs patches`.
8. Prove the result: `node tools.mjs verify`.
9. Name what is new: `node tools.mjs unnamed` lists it. Classes, members and top-level variables go in with `names`,
   locals with `locals --take`. Look at the notes of the update too: they list locals that now hold another value.
10. In openclient: `npm test` and `npm run build`. Then go through `live-check.md` in this repository on your own
   account.
11. Commit openclient, then `names.json` and `state.json` here. The protocols job fetches the new active release
    from the source `state.json` pins.

To undo an update before committing: `git restore src` in openclient and `git restore names.json state.json` here.

## CI

| Workflow | When | What it does |
|---|---|---|
| `check` | every push and pull request | `npm ci` and `npm test` |
| `update` | by hand, and every four hours when the repository variable `AUTO_UPDATE` is `true` | `fetch`, `update latest`, `verify`, and openclient's tests and build; pushes both repositories when all of it passes, with the `OPENCLIENT_DEPLOY_KEY` deploy key |
| `protocols` | every four hours, and by hand | tests, `fetch`, then `protocols` into a checkout of habbolab/gamedata, and pushes any change with the `GAMEDATA_DEPLOY_KEY` deploy key |

The sandbox gets a release before the hotels do. openclient speaks each hotel's own release with a protocol file, so it can
be ahead of them.

The update job stops at the first conflict or failing test and pushes nothing. Its summary lists what still needs a name;
the client works without those names.

The protocols job needs the active release to carry names to every other release. `vendor/` is not committed, so
`fetch` downloads the active release from the address `state.json` pins. Habbo keeps old releases on its CDN under
versioned paths after the hotels move on, and the sha256 in `state.json` makes sure it is the same build. When a
site cannot be read, the job still writes and publishes what it has, then fails so the gap is visible.

## License

[MIT](LICENSE). Habbo and its client belong to Sulake; this repository holds none of it.
