// Marks what a patch changed in a source file: `// patch <id>` before each changed run of lines, `// end patch <id>`
// after it. Marks of earlier patches stay where they were.
import * as acorn from 'acorn';

const MARK = /^\s*\/\/ (?:end )?patch [\w.-]+\s*$/;

function pairs(a, b) {
  const [n, m] = [a.length, b.length];
  const max = n + m;
  const trace = [];
  const v = new Int32Array(2 * max + 2);
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && a[i] === b[j]) {
        i++;
        j++;
      }
      v[max + k] = i;
      if (i >= n && j >= m) break outer;
    }
  }
  const out = [];
  let [i, j] = [n, m];
  for (let d = trace.length - 1; d >= 0 && (i > 0 || j > 0); d--) {
    const row = trace[d];
    const k = i - j;
    const pk = k === -d || (k !== d && row[max + k - 1] < row[max + k + 1]) ? k + 1 : k - 1;
    const pi = row[max + pk];
    const pj = pi - pk;
    while (i > pi && j > pj) out.push([--i, --j]);
    if (d > 0) [i, j] = [pi, pj];
  }
  return out.reverse();
}

const tokensOf = (code) => [...acorn.tokenizer(code, { ecmaVersion: 'latest', sourceType: 'module' })].map((t) => `${t.type.label}:${t.value}`).join('\u0001');

export function annotate(before, after, id) {
  const old = [];
  let pending = [];
  for (const line of before.split('\n')) {
    if (MARK.test(line)) pending.push(line);
    else {
      old.push({ line, marks: pending });
      pending = [];
    }
  }
  const tail = pending;
  const next = after.split('\n');
  const matched = pairs(old.map((o) => o.line), next);
  const out = [];
  const indent = (line) => (line ?? '').match(/^\s*/)[0];
  let [i, j] = [0, 0];
  let open = null;
  const close = () => {
    if (open) out.push(`${open}// end patch ${id}`);
    open = null;
  };
  const gap = (toI, toJ) => {
    const removed = old.slice(i, toI);
    const marks = removed.flatMap((o) => o.marks);
    const added = next.slice(j, toJ);
    if (added.length || removed.some((o) => o.line.trim() !== '')) {
      const pad = indent(added.length ? added[0] : next[toJ]);
      if (open === null) out.push(...marks, `${pad}// patch ${id}`);
      else out.push(...marks);
      out.push(...added);
      open ??= pad;
    } else out.push(...marks);
    [i, j] = [toI, toJ];
  };
  for (const [mi, mj] of matched) {
    let marks = old[mi].marks;
    if (mi > i || mj > j) {
      out.push(...marks.filter((m) => /\/\/ end patch/.test(m)));
      marks = marks.filter((m) => !/\/\/ end patch/.test(m));
      gap(mi, mj);
    }
    if (open !== null && !(next[mj].trim() !== '' && indent(next[mj]).length > open.length)) close();
    out.push(...marks, next[mj]);
    [i, j] = [mi + 1, mj + 1];
  }
  if (i < old.length || j < next.length) gap(old.length, next.length);
  close();
  out.push(...tail);
  const merged = [];
  for (let k = 0; k < out.length; k++) {
    const end = `// end patch ${id}`;
    if (out[k].trim() === end) {
      let q = k + 1;
      while (q < out.length && q - k <= 3 && !MARK.test(out[q])) q++;
      if (q < out.length && q - k <= 3 && out[q].trim() === `// patch ${id}`) {
        for (let r = k + 1; r < q; r++) merged.push(out[r]);
        k = q;
        continue;
      }
    }
    merged.push(out[k]);
  }
  const text = merged.join('\n');
  if (tokensOf(text) !== tokensOf(after)) {
    return `// patch ${id} (inside a text below)\n${before.split('\n').filter((l) => MARK.test(l)).join('\n')}${before.split('\n').some((l) => MARK.test(l)) ? '\n' : ''}${after}`;
  }
  return text;
}
