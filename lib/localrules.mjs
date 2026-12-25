// Names for local variables that the code itself gives: one rule per variable, the first that has an answer.
import { IDENT, RESERVED, className, isFn, keyName, segment } from './scope.mjs';

const READS = /^(readInteger|readString|readBoolean|readShort|readByte|readFloat|readDouble|readLong|bytesAvailable)$/;
const HASH = /^_?[ri][0-9a-f]{14}\d*$/;

const strip = (name) => name.replace(/^[_$#]+/, '');
const lower = (name) => {
  if (/^[A-Z0-9]+$/.test(name)) return name.toLowerCase();
  const run = name.match(/^[A-Z]+(?=[A-Z][a-z])/)?.[0];
  return run ? run.toLowerCase() + name.slice(run.length) : name[0].toLowerCase() + name.slice(1);
};
const usable = (name) =>
  name &&
  IDENT.test(name) &&
  name.length > 2 &&
  !RESERVED.has(name) &&
  !HASH.test(name) &&
  !/[a-z](As|By|For|From|To|With|Of|In|At|On)$/.test(name);
const unwrap = (node) => {
  for (;;) {
    if (!node) return node;
    if (node.type === 'AwaitExpression' || node.type === 'ParenthesizedExpression')
      node = node.argument ?? node.expression;
    else if (node.type === 'LogicalExpression' && (node.operator === '??' || node.operator === '||')) node = node.left;
    else if (node.type === 'TSAsExpression') node = node.expression;
    else return node;
  }
};
const memberName = (node) =>
  node && (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression')
    ? keyName(node.property, node.computed)
    : null;
const PREFIXED = /^(get|load|fetch|create|find|request)([A-Z][\w$]*)$/;
const NOT_A_TYPE = new Set(['Array', 'Object', 'Function', 'Promise', 'Number', 'String', 'Boolean', 'Symbol']);

const LOOKUP = /^(find|get)(Child|ListItem|Asset|Selectable|Node|Element|Parent|Widget)\w*By(Name|Tag)$/;
const WORDS = {
  txt: 'text',
  btn: 'button',
  but: 'button',
  cont: 'container',
  ctr: 'container',
  bg: 'background',
  img: 'image',
  bmp: 'bitmap',
  lbl: 'label',
  desc: 'description',
  msg: 'message',
  chk: 'checkbox',
};

// The name of a window, list item or asset looked up by a string: findChildByName("ok_btn") gives okButton.
function fromLookup(node) {
  const callee =
    node.type === 'CallExpression' || node.type === 'OptionalCallExpression' ? memberName(node.callee) : null;
  const literal = node.arguments?.[0];
  if (!LOOKUP.test(callee ?? '') || literal?.type !== 'StringLiteral') return null;
  const words = literal.value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
    .map((w) => WORDS[w] ?? w)
    .slice(-4);
  const name = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');
  return /^[a-z]/.test(name) ? name : null;
}

function fromInit(init) {
  const node = unwrap(init);
  if (!node) return null;
  const looked = fromLookup(node);
  if (looked) return looked;
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
    const name = memberName(node);
    return name ? strip(name) : null;
  }
  if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
    const callee = node.callee.type === 'Identifier' ? node.callee.name : memberName(node.callee);
    if (callee === 'indexOf' || callee === 'findIndex') return 'index';
    const match = callee?.match(PREFIXED);
    return match ? lower(match[2]) : null;
  }
  if (
    node.type === 'NewExpression' &&
    node.callee.type === 'Identifier' &&
    /^[A-Z]/.test(node.callee.name) &&
    !NOT_A_TYPE.has(node.callee.name)
  ) {
    return lower(node.callee.name);
  }
  return null;
}

const paramIndex = (local) =>
  local.binding.kind === 'param'
    ? local.fn.node.params.findIndex(
        (p) =>
          p === local.binding.path.node ||
          (p.type === 'AssignmentPattern' && p.left === local.binding.identifier) ||
          p === local.binding.identifier,
      )
    : -1;

function fieldOf(local) {
  const fields = new Set();
  for (const ref of local.binding.referencePaths) {
    const { parent } = ref;
    if (
      parent.type === 'AssignmentExpression' &&
      parent.right === ref.node &&
      ['=', '??='].includes(parent.operator) &&
      parent.left.type === 'MemberExpression' &&
      parent.left.object.type === 'ThisExpression'
    ) {
      const name = keyName(parent.left.property, parent.left.computed);
      if (name) fields.add(strip(name));
    }
  }
  return fields.size === 1 ? [...fields][0] : null;
}

function as3Param(local, lookup, file) {
  const index = paramIndex(local);
  if (index < 0 || !lookup) return null;
  const fn = local.fn;
  if (!(fn.isClassMethod() || fn.isClassPrivateMethod())) return null;
  const cls = fn.findParent((p) => p.isClass());
  const found = lookup(className(cls), file);
  const method = keyName(fn.node.key, fn.node.computed);
  if (!found || !method) return null;
  const kind = fn.node.kind === 'get' || fn.node.kind === 'set' ? `${fn.node.kind} ` : '';
  const params = found.methods.get(`${fn.node.static ? 'static ' : ''}${kind}${method}`);
  if (!params || params.length !== fn.node.params.length) return null;
  const type = params[index];
  if (!type || params.filter((t) => t === type).length > 1) return null;
  return type;
}

function forCounter(local) {
  const decl = local.binding.path.parentPath;
  const loop = decl?.parentPath;
  if (
    !loop?.isForStatement() ||
    loop.node.init !== decl.node ||
    local.binding.constantViolations.some((v) => v.parentPath !== loop)
  )
    return false;
  const { test, update } = loop.node;
  const name = local.binding.identifier.name;
  return (
    test?.type === 'BinaryExpression' &&
    ['<', '<=', '>', '>='].includes(test.operator) &&
    test.left.type === 'Identifier' &&
    test.left.name === name &&
    update &&
    ((update.type === 'UpdateExpression' && update.argument.name === name) ||
      (update.type === 'AssignmentExpression' && update.left.name === name))
  );
}

function loopBound(local) {
  const init = unwrap(local.binding.path.node?.init);
  if (
    !init ||
    init.type !== 'CallExpression' ||
    !READS.test(memberName(init.callee) ?? '') ||
    memberName(init.callee) !== 'readInteger'
  )
    return false;
  return (
    local.binding.referencePaths.length > 0 &&
    local.binding.referencePaths.every(
      (ref) =>
        ref.parent.type === 'BinaryExpression' &&
        ref.parent.right === ref.node &&
        ref.parentPath.parentPath.isForStatement() &&
        ref.parentPath.parentPath.node.test === ref.parent,
    )
  );
}

function usage(local) {
  const { binding, fn } = local;
  if (
    binding.path.isCatchClause?.() ||
    binding.path.parentPath?.isCatchClause?.() ||
    binding.path.parent?.type === 'CatchClause'
  )
    return 'error';
  if (
    binding.kind !== 'param' ||
    (binding.identifier !== fn.node.params[paramIndex(local)] &&
      fn.node.params[paramIndex(local)]?.left !== binding.identifier)
  )
    return null;
  const refs = binding.referencePaths;
  if (
    refs.length &&
    refs.some((r) => READS.test(memberName(r.parent) ?? '') && r.parent.object === r.node) &&
    refs.every(
      (r) =>
        (memberName(r.parent) && r.parent.object === r.node && READS.test(memberName(r.parent))) ||
        (r.parent.type === 'NewExpression' && r.parent.arguments.includes(r.node)),
    )
  )
    return 'wrapper';
  const keys = new Set(
    refs.map((r) =>
      r.parent.type === 'ObjectProperty' && r.parent.value === r.node && !r.parent.shorthand
        ? keyName(r.parent.key, r.parent.computed)
        : null,
    ),
  );
  if (refs.length && keys.size === 1 && !keys.has(null)) return [...keys][0];
  const lists = new Set(
    refs.map((r) => {
      const list =
        r.parent.type === 'CallExpression' && r.parent.arguments.length === 1 && r.parent.arguments[0] === r.node
          ? r.parent.callee
          : null;
      if (
        !list ||
        !/^(push|includes|indexOf)$/.test(memberName(list) ?? '') ||
        list.object.type !== 'MemberExpression' ||
        list.object.object.type !== 'ThisExpression'
      )
        return null;
      return keyName(list.object.property, list.object.computed);
    }),
  );
  if (refs.length && lists.size === 1 && !lists.has(null)) {
    const plural = strip([...lists][0]);
    if (/[^s]s$/.test(plural) && !/(ss|us|is)$/.test(plural)) return plural.slice(0, -1);
  }
  if (fn.node.params.length === 1) {
    const seg = segment(fn) ?? '';
    const own = seg
      .replace(/^.*\./, '')
      .replace(/^(static |get |set )+/, '')
      .replace(/=$/, '');
    if (/^(on|handle)[A-Z]/.test(own)) return 'event';
    if (fn.isArrowFunctionExpression() && fn.node.body.type === 'CallExpression') {
      const call = fn.node.body;
      const target = memberName(call.callee);
      if (
        call.callee.object?.type === 'ThisExpression' &&
        /^(on|handle)[A-Z]/.test(target ?? '') &&
        call.arguments.length === 1 &&
        call.arguments[0].type === 'Identifier' &&
        call.arguments[0].name === binding.identifier.name
      )
        return 'event';
    }
  }
  if (fn.isClassMethod() && fn.node.kind === 'constructor' && refs.length === 1) {
    const call = refs[0].parent;
    const cls = fn.findParent((p) => p.isClass());
    const base = cls.node.superClass?.type === 'Identifier' ? cls.node.superClass.name : '';
    if (
      call.type === 'CallExpression' &&
      call.callee.type === 'Super' &&
      call.arguments[0] === refs[0].node &&
      /MessageEvent$/.test(base)
    )
      return 'callback';
  }
  return null;
}

// The name the build kept for a function: __name(owt, "hexWrite"), or owt = __name(function () {}, "hexWrite").
function keptName({ binding }) {
  const calls = [
    ...binding.referencePaths.filter((ref) => ref.listKey === 'arguments' && ref.key === 0).map((ref) => ref.parent),
    binding.path.node.init,
  ];
  const call = calls.find(
    (node) =>
      node?.type === 'CallExpression' && node.callee.name === '__name' && node.arguments[1]?.type === 'StringLiteral',
  );
  const name = call?.arguments[1].value;
  return name && IDENT.test(name) && !RESERVED.has(name) && !HASH.test(name) && !name.startsWith('_0x') ? name : null;
}

function counter(local) {
  if (!forCounter(local)) return null;
  let outer = 0;
  for (let p = local.binding.path.parentPath.parentPath.parentPath; p && !isFn(p); p = p.parentPath)
    if (p.isForStatement()) outer++;
  return ['i', 'j', 'k'][outer] ?? null;
}

const RULES = {
  kept: keptName,
  field: (local) => (local.binding.kind === 'param' ? fieldOf(local) : null),
  as3: (local, { file, as3 }) => {
    const type = local.binding.kind === 'param' ? as3Param(local, as3?.lookup, file) : null;
    return type && as3.typeName(type);
  },
  init: ({ binding }) =>
    binding.path.isVariableDeclarator() && !binding.constantViolations.length ? fromInit(binding.path.node.init) : null,
  count: (local) => (local.binding.path.isVariableDeclarator() && loopBound(local) ? 'count' : null),
  counter: (local) => (local.binding.path.isVariableDeclarator() ? counter(local) : null),
  usage,
  unused: ({ binding }) => (binding.references || binding.constantViolations.length ? null : 'unused'),
};
const ANY_LENGTH = new Set(['kept', 'counter']);

export function propose(locals, context = {}) {
  const wanted = new Map();
  const rules = new Map();
  for (const local of locals) {
    for (const [rule, give] of Object.entries(RULES)) {
      const name = give(local, context);
      if (!name || !(ANY_LENGTH.has(rule) || usable(name))) continue;
      wanted.set(local.binding, name);
      rules.set(local.binding, rule);
      break;
    }
  }
  return { wanted, rules };
}
