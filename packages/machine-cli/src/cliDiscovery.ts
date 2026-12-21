import { networkInterfaces } from 'node:os';
import { DISCOVERY_PORT, planInterfaces, type CategoryRead, type DiscoveryMode, type InterfacePlan, type NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { createCategoryReader } from './discoveryCategories.js';
import { readDiscoveryMode, writeDiscoveryMode } from './discoveryStore.js';
import { nobodyAnsweredDetailed, realScan } from './joinScan.js';
import { loadNetwork } from './network.js';
import { appVersion } from './version.js';

// `machine discovery [view] | enable | disable | scan` (lan-discovery.md 7). The mode lives in <configDir>/discovery.json, read by the daemon every 2 s: no restart.
// `enable` asks NO question: it prints what it will use and what it skips, and the firewall note of the OS (no rule is ever created, hard rule 7).

/** Tests only (no command line option exists): the platform, the interfaces and the network category reader. Nothing in a test reads the real ones. */
export interface DiscoveryEnv {
  platform?: NodeJS.Platform;
  interfaces?: () => NetworkInterfacesShape;
  categories?: () => Promise<CategoryRead>;
}

const SUBS = 'view, enable, disable, scan';

const firewallNote = (platform: NodeJS.Platform): string => {
  const specific =
    platform === 'win32'
      ? `Windows: when the firewall asks, allow node.exe on the network profile in use (inbound UDP ${DISCOVERY_PORT})`
      : platform === 'darwin'
        ? 'macOS: when asked, allow incoming connections for node (System Settings, Network, Firewall)'
        : `Linux: allow inbound UDP ${DISCOVERY_PORT} (ufw allow ${DISCOVERY_PORT}/udp, or the firewalld equivalent)`;
  return `${specific}. No firewall rule is created by machine; if the firewall blocks it the status line says nobody was heard`;
};

async function planFor(ctx: CommandContext, mode: DiscoveryMode): Promise<{ plan: InterfacePlan; platform: NodeJS.Platform }> {
  const env = ctx.io.discoveryEnv ?? {};
  const platform = env.platform ?? process.platform;
  const categories = await (env.categories ?? createCategoryReader({ platform, now: () => Date.now() }))();
  return { plan: planInterfaces({ mode, platform, interfaces: (env.interfaces ?? (() => networkInterfaces() as never))(), categories, windowOpen: false }), platform };
}

const listActive = (plan: InterfacePlan): string => (plan.active.length === 0 ? 'none' : plan.active.map((a) => `${a.address} (${a.name})`).join(', '));
const listSkipped = (plan: InterfacePlan): string[] => plan.skipped.map((s) => `${s.name} ${s.address}: ${s.reason}`);

/** The status line of the running daemon, or undefined when no daemon answers. */
async function daemonLine(ctx: CommandContext): Promise<{ line: string; document: unknown } | undefined> {
  const client = createDaemonClient({ configDir: ctx.configDir, commands: makeCommands(ctx.configDir, appVersion) }) as unknown as { isRunning(): Promise<boolean>; send(command: string): Promise<unknown> };
  if (!(await client.isRunning())) return undefined;
  try {
    const answer = (await client.send('discoveryStatus')) as { ok?: boolean; line?: string; message?: string };
    if (answer.ok === true && answer.line !== undefined) return { line: answer.line, document: answer };
    return { line: `[warn] the daemon could not tell its discovery state (${answer.message ?? 'no answer'})`, document: answer };
  } catch (e) {
    return { line: `[warn] the daemon could not tell its discovery state (${(e as Error).message}${/Unknown command/.test((e as Error).message) ? ': it is older than this CLI, run `machine cli update` and restart it' : ''})`, document: undefined };
  }
}

export async function runDiscovery(ctx: CommandContext): Promise<number> {
  const { rest, fail, emit, configDir } = ctx;
  const sub = rest[0] ?? 'view';
  if (!['view', 'enable', 'disable', 'scan'].includes(sub)) return fail(`unknown discovery command "${sub}": use one of ${SUBS} (see \`machine discovery --help\`)`, EXIT.usage);
  if (rest.length > 1) return fail(`unexpected argument "${rest[1]}" for \`machine discovery ${sub}\`: see \`machine discovery --help\``, EXIT.usage);

  if (sub === 'scan') return runScan(ctx);

  if (sub === 'disable') {
    writeDiscoveryMode(configDir, 'off');
    emit({ mode: 'off' }, '[ok] discovery is off: the daemon closes its UDP socket within 2 seconds and answers no scan, even during `machine admin invite`. Turn it on again: machine discovery enable\n');
    return EXIT.ok;
  }

  let mode: DiscoveryMode;
  try {
    mode = sub === 'enable' ? 'on' : readDiscoveryMode(configDir);
  } catch (e) {
    return fail((e as Error).message);
  }
  const { plan, platform } = await planFor(ctx, mode);
  if (sub === 'enable') {
    writeDiscoveryMode(configDir, 'on');
    const note = plan.active.length === 0 ? '[warn] no interface is usable now: discovery stays on and starts when one is up\n' : '';
    emit(
      { mode: 'on', active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped, platform },
      `[ok] discovery is on: this machine listens on UDP ${DISCOVERY_PORT} and answers the scan of \`machine join\`; the daemon applies it within 2 seconds\n` +
        `interfaces used: ${listActive(plan)}\n` +
        listSkipped(plan)
          .map((l) => `skipped: ${l}\n`)
          .join('') +
        `${platform === 'win32' ? '' : 'category: not detectable on this OS; the list above is information only, a hotel or office network is not recognised\n'}` +
        note +
        `${firewallNote(platform)}\n` +
        'turn it off: machine discovery disable (immediate, whatever the network)\n',
    );
    return EXIT.ok;
  }

  // view
  const running = await daemonLine(ctx);
  const headline =
    running?.line ??
    (plan.active.length === 0
      ? `discovery: ${mode}, nothing active (${mode === 'off' ? 'turned off' : 'see the skipped interfaces below'}; machine discovery enable to force it)`
      : `discovery: ${mode}, would use ${listActive(plan)}; the daemon is not running, so nothing listens`);
  emit(
    { mode, active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped, daemon: running === undefined ? { running: false } : { running: true, ...(running.document as object) } },
    `${headline}\nmode: ${mode} (setting file: ${configDir}/discovery.json${mode === 'auto' ? ', absent or auto' : ''})\n` +
      `active: ${listActive(plan)}\n` +
      (plan.skipped.length > 0 ? `skipped: ${listSkipped(plan).join('; ')}\n` : '') +
      (running === undefined ? 'daemon: not running (discovery listens only while the daemon runs: machine startup enable)\n' : `daemon: ${running.line}\n`) +
      'more: machine discovery enable | disable | scan\n',
  );
  return EXIT.ok;
}

async function runScan(ctx: CommandContext): Promise<number> {
  const { fail, emit, io, configDir } = ctx;
  let found: Awaited<ReturnType<typeof realScan>>;
  try {
    found = await (io.discoveryScan ?? realScan)();
  } catch (e) {
    return fail(`${(e as Error).message}`);
  }
  let enrolled: string[] = [];
  let warning = '';
  try {
    enrolled = loadNetwork(configDir, Math.floor(Date.now() / 1000)).directory.machines().map((m) => m.name);
  } catch (e) {
    warning = `[warn] the enrolled peers could not be read (${(e as Error).message}): the list of machines that did not answer is not shown\n`;
  }
  if (found.candidates.length === 0) return fail(`${nobodyAnsweredDetailed()}${enrolled.length > 0 ? `. Enrolled peers not heard: ${enrolled.join(', ')}` : ''}`);
  const answered = new Set(found.candidates.map((c) => c.name));
  const notAnswered = enrolled.filter((n) => !answered.has(n));
  const width = Math.max(...found.candidates.map((c) => c.name.length));
  emit(
    { machines: found.candidates, omitted: found.omitted, notAnswered },
    `${found.candidates.map((c) => `${c.name.padEnd(width)}  ${c.host}:${c.port}  key ${c.fingerprint}`).join('\n')}\n` +
      (found.omitted > 0 ? `${found.omitted} more answered and are not shown (at most 2 per address, 16 in all)\n` : '') +
      (notAnswered.length > 0 ? `did not answer: ${notAnswered.join(', ')} (discovery off or blocked there, asleep, or another network)\n` : '') +
      'the key is announced by the machine itself, NOT verified: it does not prove which machine this is\n' +
      warning,
  );
  return EXIT.ok;
}

/** The one line of `machine status` (and its --json document): the daemon's own words when it runs, else computed here. Never throws: a damaged setting is the line. */
export async function discoveryStatusInfo(ctx: CommandContext): Promise<{ line: string; document: Record<string, unknown> }> {
  let mode: DiscoveryMode;
  try {
    mode = readDiscoveryMode(ctx.configDir);
  } catch (e) {
    return { line: `discovery: ERROR ${(e as Error).message}`, document: { error: (e as Error).message } };
  }
  const running = await daemonLine(ctx);
  const { plan } = await planFor(ctx, mode);
  const line =
    running?.line ??
    (plan.active.length === 0
      ? `discovery: ${mode}, nothing active (${mode === 'off' ? 'turned off' : 'see machine discovery'}; machine discovery enable to force it)`
      : `discovery: ${mode}, would use ${listActive(plan)}; the daemon is not running, so nothing listens`);
  return { line, document: { mode, line, daemonRunning: running !== undefined, active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped } };
}
