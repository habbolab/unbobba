// The numbers of the messages. The vendor deals new ones every release, so the source keeps them in a file of their
// own and the message table names each number after its class: this.events[messageIds.events.PingMessageEvent].
const TABLE = /\bthis\.(events|composers)\[([0-9.e]+)\] = ([A-Za-z_$][\w$]*);/g;
const NUMBER = /\bmessageIds\.(events|composers)\.([A-Za-z_$][\w$]*)/g;
const FEWEST = 50;

export const messageFile = (path) => path.replace(/[^/]*$/, 'messageIds.json');

export function splitNumbers(text) {
  const entries = [...text.matchAll(TABLE)];
  if (entries.length < FEWEST) return null;
  const ids = { events: {}, composers: {} };
  const named = text.replace(TABLE, (whole, kind, number, name) => {
    if (name in ids[kind]) return whole;
    ids[kind][name] = Number(number);
    return `this.${kind}[messageIds.${kind}.${name}] = ${name};`;
  });
  return { text: named, ids };
}

export function joinNumbers(text, readIds) {
  let ids;
  return text.replace(NUMBER, (whole, kind, name) => {
    ids ??= readIds();
    if (!Number.isInteger(ids[kind]?.[name])) throw new Error(`messageIds.json has no number for ${kind}.${name}`);
    return ids[kind][name];
  });
}

export const renameNumbers = (text, names) =>
  text.replace(NUMBER, (whole, kind, name) => `messageIds.${kind}.${names.get(name) ?? name}`);

export const renameIds = (ids, names) =>
  Object.fromEntries(
    Object.entries(ids).map(([kind, map]) => [
      kind,
      Object.fromEntries(Object.entries(map).map(([name, id]) => [names.get(name) ?? name, id])),
    ]),
  );

export const formatIds = (ids) => `${JSON.stringify(ids, null, 1)}\n`;
