# Live check

One session on your own account. Open `release/current/index.html`, log in, go into a room of your own.

## Client

- [ ] Gamedata loads from habbolab.github.io (no CORS errors in the console).
- [ ] Furni, avatars and badges load; a second session loads them from the cache (network tab mostly empty).
- [ ] Group badges in the profile and the badge editor: backgrounds can be picked as symbols.
- [ ] Camera effects load at once; a photo can be taken and shown.
- [ ] The ? button in the navigator opens its help page (from the gamedata copy).

## Packet window (Ctrl+Shift+P)

- [ ] The log fills from login; filter, Incoming/Outgoing and Spam: off/low/medium/high all narrow it.
- [ ] Pick a packet: fields, structure, hex and expression show.
- [ ] Send `{out:AvatarExpression}{i:1}`: your avatar waves.
- [ ] Repeater: two at once (wave every 2000 ms, 3 times; dance every 3000 ms, 2 times), Stop on one, Stop all.

## Store extensions

- [ ] Mod tools (`:mod`): room info, user info (no profile window pops up), room and user chat logs, room visits, `:uc`.
- [ ] Trade blocker: after a fresh login, a trade from a non-friend closes and a note shows; a friend's trade opens.
- [ ] Market average: click a tradeable furni, the info box shows the marketplace line.
- [ ] Plant care (`:plants`): with a monster plant in the room, Treat all treats it.
- [ ] Packet triggers (`:triggers`): `key:Ctrl+1` then `{out:AvatarExpression}{i:1}` waves; `in:Chat` containing a word reacts.
- [ ] Wired overview (`:wired`): stacks and boxes match the room.
- [ ] Catalog watch: `:catalog`, Check now, then a report after the next catalog update.
- [ ] Chat log, Room info, Outfits, Furni finder, Room export: open, show the room, act.

## Settings window

- [ ] Updates: Check now, an update shows when a store version is raised, Update works.
- [ ] Remove and add an extension from a link.
