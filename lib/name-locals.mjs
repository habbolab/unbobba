// Names for the locals of source files, by the rules or as proposed, for the files and for names.json's locals. Nothing
// is written before every file is done, so one that does not parse leaves the others as they were.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyStored, record, resolve, unnamedLocals } from './locals.mjs';
import { propose } from './localrules.mjs';
import { analyze, plan, renameFile } from './scope.mjs';

const parsed = (file, text) => {
  try {
    return analyze(text);
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
};
const writeAll = (texts) => texts.forEach((text, path) => writeFileSync(path, text));

export async function nameByRules({ code, files, locals, as3 }) {
  const report = { named: {}, refused: [], stale: 0 };
  const texts = new Map();
  for (const file of files) {
    const path = join(code, file);
    const before = readFileSync(path, 'utf8');
    parsed(file, before);
    const kept = await applyStored(before, locals[file] ?? {});
    report.stale += kept.stale.length;
    const analysis = analyze(kept.text);
    const { wanted, rules } = propose(unnamedLocals(analysis, locals[file]), { file, as3 });
    const { accepted, rejected } = plan(analysis, wanted, { suffix: true });
    const result = await renameFile(analysis, accepted);
    if (result.text !== before) texts.set(path, result.text);
    for (const { binding, name, reason } of rejected)
      report.refused.push({ file, old: binding.identifier.name, new: name, reason });
    if (!result.ok) continue;
    record(locals, file, analysis, accepted);
    for (const binding of accepted.keys())
      report.named[rules.get(binding)] = (report.named[rules.get(binding)] ?? 0) + 1;
  }
  writeAll(texts);
  return report;
}

export async function nameAsProposed({ code, proposal, locals }) {
  const report = { taken: 0, already: 0, refused: [] };
  const texts = new Map();
  const byFile = Map.groupBy(proposal, (entry) => String(entry.file ?? '').replace(/^src\/code\//, ''));
  for (const [file, entries] of byFile) {
    const path = join(code, file);
    if (!file || file.includes('..') || !existsSync(path)) {
      report.refused.push(...entries.map((entry) => ({ ...entry, reason: 'no such file in src/code' })));
      continue;
    }
    const analysis = parsed(file, readFileSync(path, 'utf8'));
    const { wanted, rejected, already } = resolve(analysis, entries);
    const planned = plan(analysis, wanted);
    const result = await renameFile(analysis, planned.accepted);
    const entryOf = (binding) => analysis.byBinding.get(binding).entry;
    report.already += already;
    report.refused.push(
      ...rejected.map(({ entry, reason }) => ({ ...entry, reason })),
      ...planned.rejected.map(({ binding, reason }) => ({ ...entryOf(binding), reason })),
    );
    if (!result.ok) {
      report.refused.push(
        ...[...planned.accepted.keys()].map((binding) => ({
          ...entryOf(binding),
          reason: 'the file would not be the same program',
        })),
      );
      continue;
    }
    texts.set(path, result.text);
    record(locals, file, analysis, planned.accepted);
    report.taken += planned.accepted.size;
  }
  writeAll(texts);
  return report;
}
