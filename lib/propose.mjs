// Takes proposed names into names.json: every name is made free of what the bundle and the browser
// use, and a name that is already settled stays as it is.
import { allocator, MEMBER_HASH } from './names.mjs';

const ROOTS = [
  ['com.sulake.habbo.', 'game/'],
  ['com.sulake.habbo', 'game'],
  ['com.sulake.', ''],
  ['com.sulake', ''],
];
// A name the matcher could not give: it yields to a proposed one.
const PLACEHOLDER = /^Unknown[A-Z]/;

export function packageDir(pkg) {
  if (!pkg) return null;
  if (pkg === 'lib' || pkg.startsWith('lib.')) return pkg.replace(/\./g, '/');
  for (const [prefix, dir] of ROOTS)
    if (pkg.startsWith(prefix))
      return (dir + pkg.slice(prefix.length).replace(/\./g, '/')).replace(/\/$/, '') || 'game';
  return `other/${pkg.replace(/^(com\.)?sulake\./, '').replace(/\./g, '/')}`;
}

// The vendor's hash for one the source shows: a hash the release has, or the older one it still goes by in the source.
export function vendorHash(shown, inRelease, known) {
  if (inRelease.has(shown)) return shown;
  return Object.entries(known ?? {}).find(([, name]) => name === shown)?.[0];
}

function refuseDoubles(kind, entries) {
  const seen = new Map();
  for (const [key, value] of Object.entries(entries ?? {})) {
    const name = typeof value === 'string' ? value : value?.name;
    if (seen.has(name)) throw new Error(`${kind}: ${seen.get(name)} and ${key} are both proposed as ${name}`);
    seen.set(name, key);
  }
}

// `shown` gives the vendor's variable for the name the source has for it now.
export function mergeProposal(names, proposal, bundle, taken, shown = new Map()) {
  refuseDoubles('classes', proposal.classes);
  refuseDoubles('members', proposal.members);
  const units = bundle.units.filter((u) => u.kind === 'class' && u.binding);
  const declared = new Set(bundle.units.flatMap((u) => u.declared));
  const byId = new Map();
  for (const unit of units) byId.set(unit.own, byId.has(unit.own) ? null : unit.binding);
  const classes = Object.fromEntries(Object.entries(names.classes ?? {}).map(([k, v]) => [k, { ...v }]));
  const members = { ...(names.members ?? {}) };
  const bindings = { ...(names.bindings ?? {}) };
  const freshClass = allocator(
    new Set([...taken.variables, ...Object.values(classes).map((c) => c.name), ...Object.values(names.bindings ?? {})]),
  );
  const freshMember = allocator(new Set([...taken.members, ...Object.values(members)]));
  const skipped = [];
  let addedClasses = 0;
  let addedMembers = 0;
  for (const [key, value] of Object.entries(proposal.classes ?? {})) {
    const entry = typeof value === 'string' ? { name: value } : value;
    const id = entry?.binding ?? (declared.has(key) ? key : (shown.get(key) ?? byId.get(key)));
    if (!id || !declared.has(id) || !entry?.name) {
      skipped.push(`class ${key}: ${entry?.name ? 'not in this release' : 'no name given'}`);
      continue;
    }
    const dir = (entry.dir ?? packageDir(entry.package) ?? '') || null;
    if (classes[id] && !proposal.replace && !(PLACEHOLDER.test(classes[id].name) && !PLACEHOLDER.test(entry.name))) {
      if (dir && !classes[id].dir) classes[id].dir = dir;
      else if (classes[id].name !== entry.name) skipped.push(`class ${key}: is named ${classes[id].name} already`);
      continue;
    }
    const keep = classes[id] && [entry.name, `${entry.name}_`].includes(classes[id].name);
    classes[id] = { name: keep ? entry.name : freshClass(entry.name), ...(dir ? { dir } : {}) };
    delete bindings[id];
    addedClasses++;
  }
  for (const [key, value] of Object.entries(proposal.members ?? {})) {
    const name = typeof value === 'string' ? value : value?.name;
    const hash = vendorHash(key, taken.members, names.members);
    if (hash && members[hash] === name) continue;
    if (!hash || !name) {
      skipped.push(`member ${key}: ${name ? 'not in this release' : 'no name given'}`);
      continue;
    }
    if (members[hash] && !proposal.replace && !MEMBER_HASH.test(members[hash])) {
      skipped.push(`member ${key}: is named ${members[hash]} already`);
      continue;
    }
    members[hash] = freshMember(name);
    addedMembers++;
  }
  const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    names: { ...names, bindings, classes: sorted(classes), members: sorted(members) },
    addedClasses,
    addedMembers,
    skipped,
  };
}

export function formatNames(names) {
  const lines = (object) =>
    Object.entries(object)
      .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(',\n');
  const sections = ['classes', 'bindings', 'members', 'ids', 'privates', 'locals'].filter(
    (key) => names[key] && (key === 'classes' || key === 'members' || Object.keys(names[key]).length),
  );
  return `{\n "release": ${JSON.stringify(names.release)},\n${sections.map((key) => ` ${JSON.stringify(key)}: {\n${lines(names[key])}\n }`).join(',\n')}\n}\n`;
}
