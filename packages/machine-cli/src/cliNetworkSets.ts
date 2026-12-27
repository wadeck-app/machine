import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { connectionsFileName, networkNameProblem, unknownNetworkMessage, getErrorMessage } from '@wadeck-app/machine-core';
import { EXIT, type CommandContext } from './cliTypes.js';
import { ConnectionsError, connectionsFileOf, listNetworks, readActiveNetwork, readConnections, writeActiveNetwork } from './connectionsStore.js';
import { NotInitializedError } from './errors.js';
import { writeFileAtomic } from './fsutil.js';
import { loadNetwork } from './network.js';
import { describeAddress } from './peerAddresses.js';

// `machine network use|list|copy` (decision 198, MACH-163): one complete connections file per named network (vissigen, home...), ONE active network
// chosen by hand. The file names and the name rules are in machine-core `connectionNetworks.ts`; the reading of the active file is `connectionsStore.ts`.

const USAGE = 'usage: machine network use <name> | machine network list [--json] | machine network copy <from> <to>';

/**
 * One hint line, only for `network list`, `network use` and `peer connect --show`: the active network is "default", it holds pinned addresses and no other network exists.
 * Nothing is split or renamed by itself (a file may mix several places): the user names it by copying.
 */
export function defaultNamingHint(configDir: string): string | undefined {
  if (readActiveNetwork(configDir) !== 'default') {
    return undefined;
  }
  if (listNetworks(configDir).some((n) => n !== 'default')) {
    return undefined;
  }
  const pinned = Object.values(readConnections(configDir, 'default').peers).some((c) => (c.addresses ?? []).length > 0);
  return pinned ? '[info] your pinned addresses are the network "default"; name it: `machine network copy default <name>`, then `machine network use <name>` (connections.json is never changed)\n' : undefined;
}

function peerNames(ctx: CommandContext): (uuid: string) => string {
  try {
    const directory = loadNetwork(ctx.configDir, Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000)).directory;
    return (uuid) => directory.find(uuid)?.name ?? uuid;
  } catch {
    return (uuid) => uuid;
  }
}

interface NetworkRow {
  name: string;
  file: string;
  active: boolean;
  exists: boolean;
  peers: Array<{ name: string; uuid: string; addresses: string[] }>;
  problem?: string;
}

function rows(ctx: CommandContext, active: string): NetworkRow[] {
  const nameOf = peerNames(ctx);
  return listNetworks(ctx.configDir).map((name): NetworkRow => {
    const file = connectionsFileOf(ctx.configDir, name);
    const row: NetworkRow = { name, file, active: name === active, exists: existsSync(file), peers: [] };
    if (!row.exists) {
      return row;
    }
    try {
      for (const [uuid, c] of Object.entries(readConnections(ctx.configDir, name).peers)) {
        if ((c.addresses ?? []).length > 0) {
          row.peers.push({ name: nameOf(uuid), uuid, addresses: (c.addresses ?? []).map(describeAddress) });
        }
      }
      row.peers.sort((x, y) => x.name.localeCompare(y.name));
    } catch (e) {
      row.problem = (e as Error).message;
    }
    return row;
  });
}

function list(ctx: CommandContext): number {
  const active = readActiveNetwork(ctx.configDir);
  const all = rows(ctx, active);
  if (ctx.args.json) {
    ctx.emit({ active, networks: all.map((r) => ({ name: r.name, file: r.file, active: r.active, exists: r.exists, peers: r.peers, ...(r.problem !== undefined ? { problem: r.problem } : {}) })) }, '');
    return EXIT.ok;
  }
  const w = Math.max(...all.map((r) => r.name.length));
  const f = Math.max(...all.map((r) => basename(r.file).length));
  const lines = all.map((r) => {
    const summary = r.problem !== undefined ? `[warn] ${r.problem}` : !r.exists ? '(no file: nothing pinned)' : r.peers.length === 0 ? '(no address pinned)' : r.peers.map((p) => `${p.name} ${p.addresses.join(', ')}`).join('; ');
    return `${r.active ? '*' : ' '} ${r.name.padEnd(w)}  ${basename(r.file).padEnd(f)}  ${summary}`;
  });
  ctx.io.stdout(`${lines.join('\n')}\n* = active network (\`machine network use <name>\` switches, \`machine network copy <from> <to>\` duplicates one)\n`);
  const hint = defaultNamingHint(ctx.configDir);
  if (hint !== undefined) {
    ctx.io.stderr(hint);
  }
  return EXIT.ok;
}

function use(ctx: CommandContext, name: string): number {
  const problem = networkNameProblem(name);
  if (problem !== undefined) {
    return ctx.fail(problem, EXIT.usage);
  }
  const known = listNetworks(ctx.configDir);
  if (!known.includes(name)) {
    return ctx.fail(unknownNetworkMessage(name, known), EXIT.usage);
  }
  const before = readActiveNetwork(ctx.configDir);
  writeActiveNetwork(ctx.configDir, name);
  ctx.emit({ active: name, was: before }, `[ok] active network: ${name}${before === name ? ' (already active)' : ` (was ${before})`}; no file was changed\n`);
  const hint = defaultNamingHint(ctx.configDir);
  if (hint !== undefined && !ctx.args.json) {
    ctx.io.stderr(hint);
  }
  return EXIT.ok;
}

function copy(ctx: CommandContext, from: string, to: string): number {
  for (const name of [from, to]) {
    const problem = networkNameProblem(name);
    if (problem !== undefined) {
      return ctx.fail(problem, EXIT.usage);
    }
  }
  const known = listNetworks(ctx.configDir);
  if (!known.includes(from)) {
    return ctx.fail(unknownNetworkMessage(from, known), EXIT.usage);
  }
  const source = connectionsFileOf(ctx.configDir, from);
  if (!existsSync(source)) {
    return ctx.fail(`network "${from}" has no file to copy (known: ${known.join(', ')}; ${connectionsFileName(from)} does not exist): pin something first with \`machine peer connect <machine> --network ${from} --address <host:port>\``, EXIT.usage);
  }
  const target = connectionsFileOf(ctx.configDir, to);
  if (existsSync(target)) {
    return ctx.fail(`network "${to}" already exists (${basename(target)}): nothing was overwritten; pick another name, or delete that file by hand if you want to replace it`, EXIT.usage);
  }
  // A source that does not validate is refused here, with the message of the file.
  const parsed = readConnections(ctx.configDir, from);
  const sourceBytes = readFileSync(source);
  writeFileAtomic(target, sourceBytes.toString('utf8'), 0o644);
  const peers = Object.values(parsed.peers);
  const addresses = peers.reduce((n, c) => n + (c.addresses ?? []).length, 0);
  ctx.emit(
    { from, to, file: target, source: source, peers: peers.length, addresses, sourceChanged: false, active: readActiveNetwork(ctx.configDir) },
    `[ok] network "${to}" created from "${from}": ${peers.length} peer${peers.length === 1 ? '' : 's'} with settings, ${addresses} pinned address${addresses === 1 ? '' : 'es'} copied to ${target}\n` +
      `     "${from}" (${basename(source)}) was left unchanged. "${to}" is NOT active yet: \`machine network use ${to}\` switches to it (the active network stays "${readActiveNetwork(ctx.configDir)}" until then)\n`,
  );
  return EXIT.ok;
}

export async function runNetworkSets(ctx: CommandContext): Promise<number> {
  const [sub, first, second, extra] = ctx.rest;
  try {
    if (sub === 'list') {
      return first === undefined ? list(ctx) : ctx.fail(`unexpected argument "${first}": ${USAGE}`, EXIT.usage);
    }
    if (sub === 'use') {
      return first === undefined || second !== undefined ? ctx.fail('usage: machine network use <name>', EXIT.usage) : use(ctx, first);
    }
    if (sub === 'copy') {
      return first === undefined || second === undefined || extra !== undefined ? ctx.fail('usage: machine network copy <from> <to>', EXIT.usage) : copy(ctx, first, second);
    }
  } catch (e) {
    if (e instanceof ConnectionsError || e instanceof NotInitializedError) {
      return ctx.fail(getErrorMessage(e));
    }
    throw e;
  }
  return ctx.fail(sub === undefined ? USAGE : `unknown subcommand "${sub}": ${USAGE}`, EXIT.usage);
}
