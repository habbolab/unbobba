// Names for the locals of source files, by the rules or as proposed, written to the files and to names.json's locals.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyStored, record, resolve, unnamedLocals } from './locals.mjs';
import { propose } from './localrules.mjs';
import { analyze, plan, renameFile } from './scope.mjs';

export async function nameByRules({ code, files, locals, as3 }) {
  const report = { named: {}, refused: [], stale: 0 };
  for (const file of files) {
    const path = join(code, file);
    const before = readFileSync(path, 'utf8');
    const kept = await applyStored(before, locals[file] ?? {});
    report.stale += kept.stale.length;
    const analysis = analyze(kept.text);
    const { wanted, rules } = propose(unnamedLocals(analysis, locals[file]), { file, as3 });
    const { accepted, rejected } = plan(analysis, wanted, { suffix: true });
    const result = await renameFile(analysis, accepted);
    if (result.text !== before) writeFileSync(path, result.text);
    for (const { binding, name, reason } of rejected)
      report.refused.push({ file, old: binding.identifier.name, new: name, reason });
    if (!result.ok) continue;
    record(locals, file, analysis, accepted);
    for (const binding of accepted.keys())
      report.named[rules.get(binding)] = (report.named[rules.get(binding)] ?? 0) + 1;
  }
  return report;
}

export async function nameAsProposed({ code, proposal, locals }) {
  const report = { taken: 0, already: 0, refused: [] };
  const byFile = Map.groupBy(proposal, (entry) => String(entry.file ?? '').replace(/^src\/code\//, ''));
  for (const [file, entries] of byFile) {
    const path = join(code, file);
    if (!file || file.includes('..') || !existsSync(path)) {
      report.refused.push(...entries.map((entry) => ({ ...entry, reason: 'no such file in src/code' })));
      continue;
    }
    const analysis = analyze(readFileSync(path, 'utf8'));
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
    writeFileSync(path, result.text);
    record(locals, file, analysis, planned.accepted);
    report.taken += planned.accepted.size;
  }
  return report;
}
