import { AUDIT_KEEP_TAIL_LINES, AUDIT_SEGMENT_MAX_BYTES } from '@wadeck-app/machine-core';
import { applyAuditPrune, planAuditPrune } from './auditAdmin.js';
import { auditLayout, listArchives, planMigrationOfFile, verifyAuditFiles } from './auditStore.js';
import { unknownSubcommandMessage } from './cliHelp.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { readDaemonState } from './daemonPortFile.js';
import { promptLine } from './prompt.js';
import { FileAuditLog } from './stores.js';
import { existsSync, statSync } from 'node:fs';
import { auditLogFile } from './requestsView.js';

// `machine audit verify | prune | migrate` (audit-rotation.md, ROT-6, ROT-7, ROT-13). Local files only: no relay, no passphrase.
// `verify` is read-only and works while the daemon runs. `prune` and `migrate` write the log, and the daemon holds the chain head of the log in its
// memory: a second writer would break its chain. They refuse to run while the daemon runs, with the fix.

const MIB = 1024 * 1024;
const mib = (bytes: number): string => (bytes / MIB).toFixed(1);

function daemonGuard(ctx: CommandContext, what: string): string | undefined {
  const state = readDaemonState(ctx.configDir, ctx.io.startup?.isAlive);
  if (!state.running) return undefined;
  return `the daemon of this machine is running (pid ${state.pid}) and keeps the chain head of the audit log in its memory: ${what} would write the log behind its back and break its chain. Stop it first (\`machine stop\`), run the command, then start it again`;
}

function usageValue(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text)) throw new Error(`${flag} must be a whole number (0 or more), got "${text}"`);
  return Number(text);
}

export async function runAuditCommand(ctx: CommandContext): Promise<number> {
  const { args, rest, fail } = ctx;
  const [sub, ...more] = rest;
  if (sub !== 'verify' && sub !== 'prune' && sub !== 'migrate') return fail(unknownSubcommandMessage('audit', sub), EXIT.usage);
  if (more.length > 0) return fail(`unexpected argument "${more[0]}" for \`machine audit ${sub}\`: see \`machine audit ${sub} --help\``, EXIT.usage);
  if (args.keep !== undefined && sub !== 'prune') return fail('--keep only applies to `machine audit prune` (the number of newest archives to keep)', EXIT.usage);
  if ((args.segment !== undefined || args.active) && sub !== 'verify') return fail('--segment and --active only apply to `machine audit verify` (one segment, or the active file alone)', EXIT.usage);
  if (args.dryRun && sub === 'verify') return fail('--dry-run does not apply to `machine audit verify`: it only reads', EXIT.usage);
  if (args.yes && sub !== 'prune') return fail('--yes only applies to `machine audit prune` (it skips the y/N question)', EXIT.usage);
  if (sub === 'verify') return runVerify(ctx);
  if (sub === 'prune') return runPrune(ctx);
  return runMigrate(ctx);
}

function runVerify(ctx: CommandContext): number {
  const { args, io, fail, emit, configDir } = ctx;
  if (args.active && args.segment !== undefined) return fail('--active and --segment cannot be combined: give one of them', EXIT.usage);
  let only: 'active' | number | undefined;
  try {
    const seg = usageValue('--segment', args.segment);
    only = args.active ? 'active' : seg;
  } catch (e) {
    return fail((e as Error).message, EXIT.usage);
  }
  const file = auditLogFile(configDir);
  if (!existsSync(file) && listArchives(auditLayout(file)).archives.length === 0) {
    return fail(`there is no audit log in ${configDir}: nothing to verify. The log is created by the daemon (\`machine daemon\`) or by the first request it handles`);
  }
  let result;
  try {
    result = verifyAuditFiles(file, only === undefined ? {} : { only });
  } catch (e) {
    return fail(`the audit log cannot be read: ${(e as Error).message}. Fix the permissions of ${configDir}, then run the command again`);
  }
  const lines: string[] = [];
  for (const s of result.segments) {
    lines.push(s.ok ? `[ok] ${s.name}: ${s.entries} entries, chain ok` : `[fail] ${s.name}: ${s.entries} entries read, chain broken (see below)`);
  }
  for (const p of result.problems) lines.push(`[fail] ${p.segment}: ${p.message}`);
  for (const w of result.warnings) lines.push(`[warn] ${w}`);
  lines.push(result.ok ? `[ok] audit log verified: ${result.totalEntries} entries in ${result.segments.length} segment(s)` : `[fail] audit log NOT verified: ${result.problems.length} problem(s). Keep a copy of ${auditLayout(file).archiveDir} and ${file} for the investigation`);
  emit(result, `${lines.join('\n')}\n`);
  return result.ok ? EXIT.ok : EXIT.failure;
}

async function runPrune(ctx: CommandContext): Promise<number> {
  const { args, io, fail, emit, configDir } = ctx;
  if (args.keep === undefined) {
    return fail('machine audit prune needs --keep <n>: the number of newest archives to keep (1 or more, for example --keep 20). There is no default: pruning deletes history', EXIT.usage);
  }
  let keep: number;
  try {
    keep = usageValue('--keep', args.keep) as number;
  } catch (e) {
    return fail((e as Error).message, EXIT.usage);
  }
  const file = auditLogFile(configDir);
  let plan;
  try {
    plan = planAuditPrune(file, keep, 'cli');
  } catch (e) {
    return fail((e as Error).message);
  }
  if (!plan.ok) return fail(plan.message, plan.message.startsWith('--keep') ? EXIT.usage : EXIT.failure);
  if (plan.delete.length === 0) {
    emit({ deleted: 0, kept: plan.keep.length }, `[ok] nothing to prune: ${plan.keep.length} archived segment(s), at most ${keep} kept\n`);
    return EXIT.ok;
  }
  const listing = plan.delete.map((a) => `  ${a.name}  entries #${a.firstSeq + 1}..#${a.lastSeq + 1}  ${a.oldestTs} .. ${a.newestTs}  ${(a.bytes / 1024).toFixed(0)} KiB`);
  const intro = `will delete ${plan.delete.length} archived segment(s) (${mib(plan.deleteBytes)} MiB), the oldest, and keep the newest ${plan.keep.length}:`;
  if (args.dryRun) {
    emit({ dryRun: true, delete: plan.delete, keep: plan.keep.length }, `[info] ${intro}\n${listing.join('\n')}\n[info] --dry-run: nothing was deleted, nothing was written\n`);
    return EXIT.ok;
  }
  const blocked = daemonGuard(ctx, 'prune');
  if (blocked !== undefined) return fail(blocked);
  io.stderr(`[info] ${intro}\n${listing.join('\n')}\n`);
  if (!args.yes) {
    let answer: string;
    try {
      answer = await (io.ask ?? ((label: string) => promptLine(label)))('The deletion is recorded in the audit log first and cannot be undone. Delete these segments? [y/N] ');
    } catch (e) {
      return fail(`no answer could be read (${(e as Error).message}): nothing was deleted. Run the command in a terminal, or add --yes in a script`);
    }
    if (!/^y(es)?$/i.test(answer.trim())) {
      io.stderr('[info] nothing was deleted\n');
      return EXIT.failure;
    }
  }
  try {
    const done = applyAuditPrune(file, plan);
    emit({ deleted: done.deleted, kept: plan.keep.length, recorded: true }, `[ok] ${done.deleted} segment(s) deleted after the \`audit-pruned\` entry was chained in the log (\`machine log --all\` shows it); ${plan.keep.length} kept\n`);
    return EXIT.ok;
  } catch (e) {
    return fail(`prune failed: ${(e as Error).message}. If the \`audit-pruned\` entry was already written, run the same command again: it deletes the files without writing a second entry`);
  }
}

function runMigrate(ctx: CommandContext): number {
  const { args, fail, emit, configDir } = ctx;
  const file = auditLogFile(configDir);
  const layout = auditLayout(file);
  if (!existsSync(file)) return fail(`there is no audit log in ${configDir}: nothing to migrate`);
  const { archives } = listArchives(layout);
  if (archives.length > 0) {
    emit({ migrated: false, segments: archives.length }, `[ok] the audit log is already in segments (${archives.length} archived): nothing to migrate\n`);
    return EXIT.ok;
  }
  const size = statSync(file).size;
  if (size <= AUDIT_SEGMENT_MAX_BYTES) {
    emit({ migrated: false, bytes: size }, `[ok] audit.log is ${mib(size)} MiB, not above ${mib(AUDIT_SEGMENT_MAX_BYTES)} MiB: nothing to migrate (it rotates by itself when it grows)\n`);
    return EXIT.ok;
  }
  const planned = planMigrationOfFile(layout);
  if (!planned.ok) return fail(planned.message);
  const p = planned.plan;
  const describe = `${file} (${p.entries} entries, ${mib(p.originalBytes)} MiB) into ${p.segments} segment(s) of at most ${mib(AUDIT_SEGMENT_MAX_BYTES)} MiB; the newest ${AUDIT_KEEP_TAIL_LINES} entries stay in the active file; no line is rewritten`;
  if (args.dryRun) {
    emit({ dryRun: true, segments: p.segments, entries: p.entries, originalSha256: p.originalSha256 }, `[info] would cut ${describe}\n[info] --dry-run: nothing was written\n`);
    return EXIT.ok;
  }
  const blocked = daemonGuard(ctx, 'migrate');
  if (blocked !== undefined) return fail(blocked);
  try {
    // The log migrates itself when it opens above the limit (ROT-13): the same code runs here and at the start of the daemon.
    const log = new FileAuditLog(file, { onNotice: (t) => ctx.io.stderr(`[info] ${t}\n`) });
    const after = listArchives(layout).archives.length;
    emit({ migrated: true, segments: after, warnings: log.warnings }, `[ok] migrated ${describe}\n${log.warnings.map((w) => `[warn] ${w}\n`).join('')}`);
    return EXIT.ok;
  } catch (e) {
    return fail(`migration failed: ${(e as Error).message}. The original audit.log is untouched until the last step; run machine audit verify`);
  }
}
