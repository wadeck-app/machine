// `machine batch-allow <machine> --manifest <file|-> --check [--json]` (allow-set-request.md, phase 1, the part with NO wire change).
// It ONLY validates a manifest and prints a summary: no connection, no daemon, no key, no configuration directory needed, nothing written. The tool author runs it
// in its own tests. Without --check the command refuses loudly: the frames and the transport between machines are NOT built.

import { readFileSync, statSync } from 'node:fs';
import { MANIFEST_MAX_BYTES, SHELLS, formatManifestError, formatManifestSummary, manifestSizeError, parseManifest, resolveRunShell, summarizeManifest, INPUT_MAX_BYTES_CEILING, type ManifestError } from '@wadeck-app/machine-core';
import { EXIT, type CommandContext } from './cliTypes.js';
import { readProcessStdin } from './stdinSource.js';

export const BATCH_ALLOW_NOT_BUILT = 'sending a set is not available yet: the transport between machines is not built (spec allow-set-request.md phase 1); use --check to validate a manifest';

type ManifestText = { ok: true; text: string } | { ok: false; kind: 'usage' | 'invalid'; message: string; errors?: ManifestError[] };

const invalid = (error: ManifestError): ManifestText => ({ ok: false, kind: 'invalid', message: error.message, errors: [error] });

function decode(bytes: Buffer): ManifestText {
  try {
    // ignoreBOM: a byte order mark stays in the text, so that the validator names it (the default would drop it silently).
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return invalid({ field: 'manifest', message: 'the manifest is not valid UTF-8 text', fix: 'write the JSON as UTF-8 (the tool must print UTF-8 on stdout; PowerShell: [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false))' });
  }
}

async function readManifest(source: string, io: CommandContext['io']): Promise<ManifestText> {
  if (source === '-') {
    // A terminal has no manifest to give: say so instead of waiting for typed input. An injected reader (tests) is never a terminal unless said.
    const tty = io.stdinIsTty ?? (io.readStdin === undefined && process.stdin.isTTY === true);
    if (tty) {
      return { ok: false, kind: 'usage', message: '--manifest - reads the standard input of this command, but it is a terminal: pipe the manifest, for example `<tool> remote manifest | machine batch-allow <machine> --manifest - --check`, or give a file with --manifest manifest.json' };
    }
    const bytes = await (io.readStdin ?? readProcessStdin)();
    if (bytes.length > MANIFEST_MAX_BYTES) {
      return invalid(manifestSizeError(bytes.length, bytes.length > INPUT_MAX_BYTES_CEILING));
    }
    return decode(bytes);
  }
  let size: number;
  try {
    const stat = statSync(source);
    if (!stat.isFile()) {
      return { ok: false, kind: 'usage', message: `--manifest ${source}: it is not a file; give a file, or - for the standard input` };
    }
    size = stat.size;
  } catch (e) {
    return { ok: false, kind: 'usage', message: `--manifest ${source}: cannot read the file (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); check the path, or pipe the manifest with --manifest -` };
  }
  // The size is known before the read: a file of any size never fills the memory of this command.
  if (size > MANIFEST_MAX_BYTES) {
    return invalid(manifestSizeError(size));
  }
  try {
    return decode(readFileSync(source));
  } catch (e) {
    return { ok: false, kind: 'usage', message: `--manifest ${source}: cannot read the file (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})` };
  }
}

/** The options of the spec that this phase does not build: named as such, never taken for a typo. */
const NOT_BUILT_OPTIONS: Array<[string, (a: CommandContext['args']) => boolean]> = [
  ['--status', (a) => a.batchStatus === true],
  ['--withdraw', (a) => a.withdraw !== undefined],
  ['--ttl', (a) => a.ttl !== undefined],
  ['--wait', (a) => a.wait !== undefined],
  ['--why', (a) => a.why !== undefined],
];

export async function runBatchAllow(ctx: CommandContext): Promise<number> {
  const { args, rest, io } = ctx;
  const usage = (message: string): number => ctx.fail(message, EXIT.usage);
  const machine = rest[0];
  if (machine === undefined) {
    return usage('batch-allow needs the machine the set is for, even with --check (the command line is the one of the real call): `machine batch-allow <machine> --manifest <file|-> --check`');
  }
  if (args.manifest === undefined) {
    return usage('batch-allow needs --manifest <file|->: the JSON document a tool prints (`<tool> remote manifest | machine batch-allow <machine> --manifest - --check`)');
  }
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return usage(`unknown shell "${args.shell}": expected one of ${SHELLS.join(', ')}`);
  }
  for (const [flag, used] of NOT_BUILT_OPTIONS) {
    if (used(args)) {
      return usage(`${flag} is not available yet: it belongs to sending a set, and the transport between machines is not built (spec allow-set-request.md phase 1); remove it, and use --check to validate a manifest`);
    }
  }
  if (!args.check) {
    return usage(BATCH_ALLOW_NOT_BUILT);
  }
  const chosen = resolveRunShell({ explicit: args.shell, platform: process.platform });
  const source = chosen.source === 'explicit' ? 'flag' : 'assumed';
  const read = await readManifest(args.manifest, io);
  if (!read.ok && read.kind === 'usage') {
    return usage(read.message);
  }
  const result = read.ok ? parseManifest(read.text, chosen.shell) : { ok: false as const, errors: read.errors ?? [] };
  if (!result.ok) {
    if (args.json) {
      io.stdout(`${JSON.stringify({ v: 1, valid: false, errors: result.errors }, null, 2)}\n`);
    }
    io.stderr(`[fail] manifest not valid: ${result.errors.length} ${result.errors.length === 1 ? 'problem' : 'problems'}\n${result.errors.map((e) => `  - ${formatManifestError(e)}\n`).join('')}`);
    return EXIT.failure;
  }
  const summary = summarizeManifest(result.manifest);
  if (args.json) {
    io.stdout(`${JSON.stringify({ v: 1, valid: true, machine, shell: { value: chosen.shell, source }, summary }, null, 2)}\n`);
    return EXIT.ok;
  }
  const shellWhy = source === 'flag' ? '--shell' : 'assumed: default of this machine; --shell overrides';
  io.stdout(
    [
      `[ok] manifest valid: ${summary.entries} ${summary.entries === 1 ? 'entry' : 'entries'}`,
      formatManifestSummary(summary).trimEnd(),
      `shell for the entries without one: ${chosen.shell} (${shellWhy})`,
      `checked offline: ${machine} was not resolved or contacted, nothing was sent, no key was read`,
      'sending the set is not available yet (the transport between machines is not built, spec allow-set-request.md phase 1): the owner of the target can allow these commands one by one with `machine admin allow <machine> -- "<text>"`',
      '',
    ].join('\n'),
  );
  return EXIT.ok;
}
