import { AUDIT_KEEP_TAIL_LINES, AUDIT_SEGMENT_MAX_BYTES } from '@wadeck-app/machine-core';
import { applyAuditPrune, planAuditPrune } from './auditAdmin.js';
import { auditLayout, listArchives, planMigrationOfFile, verifyAuditFiles } from './auditStore.js';
import { unknownSubcommandProblem } from './cliHelp.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { readDaemonState } from './daemonPortFile.js';
import { promptLine } from './prompt.js';
import { FileAuditLog } from './stores.js';
import { existsSync, statSync } from 'node:fs';
import { auditLogFile } from './requestsView.js';

// `machine audit verify | prune | migrate` (audit-rotation.md, ROT-6, ROT-7, ROT-13). Local files only: no relay, no passphrase.
// `verify` is read-only and works while the daemon runs. `prune` and `migrate` cut or delete segments of the log, which the daemon appends to, rotates and
// prunes itself (MACH-307: its appends re-read the head of the file, so a plain append by another writer is safe). They refuse to run while the daemon runs, with the fix.

const MIB = 1024 * 1024;
const mib = (bytes: number): string => (bytes / MIB).toFixed(1);

/** The refusal while the daemon runs: it appends to, rotates and prunes the audit log itself. Cause and fix, the why goes to the log. */
function daemonGuard(ctx: CommandContext, what: string): number | undefined {
  const state = readDaemonState(ctx.configDir, ctx.io.startup?.isAlive);
  if (!state.running) {
    return undefined;
  }
  ctx.out.detail(`the daemon appends to, rotates and prunes the audit log itself: ${what} would cut or delete segments under it (its appends re-read the head of the file, but a cut made mid-write is not safe)`);
  return ctx.out.fail(`the daemon of this machine is running (pid ${state.pid}): ${what} would write the log behind its back`, 'run `machine stop`, then the command again, then start the daemon', EXIT.failure);
}

function usageValue(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(text)) {
    throw new Error(`${flag} must be a whole number (0 or more), got "${text}"`);
  }
  return Number(text);
}

export async function runAuditCommand(ctx: CommandContext): Promise<number> {
  const { args, rest } = ctx;
  const [sub, ...more] = rest;
  const bad = (cause: string, fix: string, detail?: string): number => usageFail(ctx, problem(cause, fix, detail));
  if (sub !== 'verify' && sub !== 'prune' && sub !== 'migrate') {
    return usageFail(ctx, unknownSubcommandProblem('audit', sub));
  }
  if (more.length > 0) {
    return usageFail(ctx, arityProblem(`audit ${sub}`, sub === 'prune' ? '--keep 20' : '', undefined, more[0], `see \`machine audit ${sub} --help\``));
  }
  if (args.keep !== undefined && sub !== 'prune') {
    return bad('--keep only applies to `machine audit prune`.', `machine audit prune --keep ${args.keep}`, 'it is the number of newest archives to keep');
  }
  if ((args.segment !== undefined || args.active) && sub !== 'verify') {
    return bad('--segment and --active only apply to `machine audit verify`.', `machine audit verify ${args.active ? '--active' : `--segment ${args.segment}`}`, 'one segment, or the active file alone');
  }
  if (args.dryRun && sub === 'verify') {
    return bad('--dry-run does not apply to `machine audit verify`: it only reads.', 'machine audit verify');
  }
  if (args.yes && sub !== 'prune') {
    return bad('--yes only applies to `machine audit prune`.', 'machine audit prune --keep <n> --yes', 'it skips the y/N question');
  }
  if (sub === 'verify') {
    return runVerify(ctx);
  }
  if (sub === 'prune') {
    return runPrune(ctx);
  }
  return runMigrate(ctx);
}

function runVerify(ctx: CommandContext): number {
  const { args, io, fail, emit, configDir } = ctx;
  if (args.active && args.segment !== undefined) {
    return usageFail(ctx, problem('--active and --segment cannot be combined.', 'machine audit verify --active', 'give one of them'));
  }
  let only: 'active' | number | undefined;
  try {
    const seg = usageValue('--segment', args.segment);
    only = args.active ? 'active' : seg;
  } catch (e) {
    return usageFail(ctx, problem(`${(e as Error).message.replace(/\.?$/, '.')}`, 'machine audit verify --segment 0'));
  }
  const file = auditLogFile(configDir);
  if (!existsSync(file) && listArchives(auditLayout(file)).archives.length === 0) {
    ctx.out.detail('the audit log is created by the daemon or by the first request it handles');
    return ctx.out.fail(`there is no audit log in ${configDir}: nothing to verify.`, 'machine daemon', EXIT.failure);
  }
  let result;
  try {
    result = verifyAuditFiles(file, only === undefined ? {} : { only });
  } catch (e) {
    return ctx.out.fail(`the audit log cannot be read: ${(e as Error).message}.`, `fix the permissions of ${configDir}, then run \`machine audit verify\` again`, EXIT.failure);
  }
  // Every segment is a fact for the log; the screen says the verdict (and what is wrong).
  for (const seg of result.segments) ctx.out.detail(seg.ok ? `${seg.name}: ${seg.entries} entries, chain ok` : `${seg.name}: ${seg.entries} entries read, chain broken`);
  for (const w of result.warnings) ctx.out.warn(w);
  for (const i of result.infos) ctx.out.progress(i);
  if (!result.ok) {
    emit(result, '');
    ctx.out.fail(`audit log NOT verified: ${result.problems.map((p) => `${p.segment}: ${p.message}`).join('; ')}`, `keep a copy of ${auditLayout(file).archiveDir} and ${file} for the investigation`, EXIT.failure);
    return EXIT.failure;
  }
  emit(result, `[ok] audit log verified: ${result.totalEntries} entries in ${result.segments.length} segment(s)\n`);
  return EXIT.ok;
}

async function runPrune(ctx: CommandContext): Promise<number> {
  const { args, io, fail, emit, configDir } = ctx;
  if (args.keep === undefined) {
    return usageFail(ctx, problem('`machine audit prune` needs --keep <n>.', 'machine audit prune --keep 20', 'the number of newest archives to keep (1 or more). There is no default: pruning deletes history'));
  }
  let keep: number;
  try {
    keep = usageValue('--keep', args.keep) as number;
  } catch (e) {
    return usageFail(ctx, problem(`${(e as Error).message.replace(/\.?$/, '.')}`, 'machine audit prune --keep 20'));
  }
  const file = auditLogFile(configDir);
  let plan;
  try {
    plan = planAuditPrune(file, keep, 'cli');
  } catch (e) {
    return fail((e as Error).message);
  }
  if (!plan.ok) {
    return plan.message.startsWith('--keep') ? usageFail(ctx, problem(`${plan.message.replace(/\.?$/, '.')}`, 'machine audit prune --keep 20')) : fail(plan.message, EXIT.failure);
  }
  if (plan.delete.length === 0) {
    emit({ deleted: 0, kept: plan.keep.length }, `[ok] nothing to prune: ${plan.keep.length} archived segment(s), at most ${keep} kept\n`);
    return EXIT.ok;
  }
  // One line per archive; the dates are a fact for the log.
  const listing = plan.delete.map((a) => `  ${a.name}  #${a.firstSeq + 1}..#${a.lastSeq + 1}  ${(a.bytes / 1024).toFixed(0)} KiB`);
  for (const a of plan.delete) ctx.out.detail(`prune: ${a.name} ${a.oldestTs} .. ${a.newestTs}`);
  const intro = `will delete ${plan.delete.length} archived segment(s) (${mib(plan.deleteBytes)} MiB), keep the newest ${plan.keep.length}`;
  if (args.dryRun) {
    emit({ dryRun: true, delete: plan.delete, keep: plan.keep.length }, `${intro}\n${listing.join('\n')}\ndry run: nothing was deleted\n`);
    return EXIT.ok;
  }
  const blocked = daemonGuard(ctx, 'prune');
  if (blocked !== undefined) {
    return blocked;
  }
  io.stderr(`[info] ${intro}\n${listing.join('\n')}\n`);
  if (!args.yes) {
    let answer: string;
    try {
      answer = await (io.ask ?? ((label: string) => promptLine(label)))('Delete these segments (recorded in the log, cannot be undone)? [y/N] ');
    } catch (e) {
      return ctx.out.fail(`no answer could be read (${(e as Error).message}): nothing was deleted.`, `run the command in a terminal, or add --yes in a script: machine audit prune --keep ${keep} --yes`, EXIT.failure);
    }
    if (!/^y(es)?$/i.test(answer.trim())) {
      io.stderr('[info] nothing was deleted\n');
      return EXIT.failure;
    }
  }
  try {
    const done = applyAuditPrune(file, plan);
    emit({ deleted: done.deleted, kept: plan.keep.length, recorded: true }, `[ok] ${done.deleted} segment(s) deleted, ${plan.keep.length} kept (recorded in the log: \`machine log --all\`)\n`);
    return EXIT.ok;
  } catch (e) {
    ctx.out.detail('if the `audit-pruned` entry was already written, running the same command again deletes the files without writing a second entry');
    return ctx.out.fail(`prune failed: ${(e as Error).message}.`, `machine audit prune --keep ${keep} --yes`, EXIT.failure);
  }
}

function runMigrate(ctx: CommandContext): number {
  const { args, fail, emit, configDir } = ctx;
  const file = auditLogFile(configDir);
  const layout = auditLayout(file);
  if (!existsSync(file)) {
    return fail(`there is no audit log in ${configDir}: nothing to migrate`);
  }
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
  if (!planned.ok) {
    return fail(planned.message);
  }
  const p = planned.plan;
  const describe = `audit.log (${p.entries} entries, ${mib(p.originalBytes)} MiB)`;
  ctx.out.detail(`migrate ${file} into ${p.segments} segment(s) of at most ${mib(AUDIT_SEGMENT_MAX_BYTES)} MiB; the newest ${AUDIT_KEEP_TAIL_LINES} entries stay in the active file; no line is rewritten`);
  if (args.dryRun) {
    emit({ dryRun: true, segments: p.segments, entries: p.entries, originalSha256: p.originalSha256 }, `would cut ${describe} into ${p.segments} segment(s): nothing was written\n`);
    return EXIT.ok;
  }
  const blocked = daemonGuard(ctx, 'migrate');
  if (blocked !== undefined) {
    return blocked;
  }
  // Cutting a big log takes seconds: say what is happening at once.
  ctx.out.progress(`Migrating ${describe}...`);
  try {
    // The log migrates itself when it opens above the limit (ROT-13): the same code runs here and at the start of the daemon.
    const log = new FileAuditLog(file, { onNotice: (t) => ctx.out.detail(t) });
    const after = listArchives(layout).archives.length;
    emit({ migrated: true, segments: after, warnings: log.warnings }, `[ok] migrated into ${after} segment(s)\n`);
    for (const w of log.warnings) ctx.out.warn(w);
    return EXIT.ok;
  } catch (e) {
    ctx.out.detail('the original audit.log is untouched until the last step');
    return ctx.out.fail(`migration failed: ${(e as Error).message}.`, 'machine audit verify', EXIT.failure);
  }
}
