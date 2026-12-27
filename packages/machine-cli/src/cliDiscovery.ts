import { networkInterfaces } from 'node:os';
import { DISCOVERY_PORT, planInterfaces, type CategoryRead, type DiscoveryMode, type InterfacePlan, type NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import { makeCommands } from './commands.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { createCategoryReader } from './discoveryCategories.js';
import { readDiscoveryMode, writeDiscoveryMode } from './discoveryStore.js';
import { realScan } from './joinScan.js';
import { loadNetwork } from './network.js';
import { appVersion } from './version.js';
import { arityProblem, problem, usageFail } from './usageFail.js';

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
  return `${specific}; machine creates no firewall rule`;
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
  if (!(await client.isRunning())) {
    return undefined;
  }
  try {
    const answer = (await client.send('discoveryStatus')) as { ok?: boolean; line?: string; message?: string };
    if (answer.ok === true && answer.line !== undefined) {
      return { line: answer.line, document: answer };
    }
    return { line: `[warn] the daemon could not tell its discovery state (${answer.message ?? 'no answer'})`, document: answer };
  } catch (e) {
    return { line: `[warn] the daemon could not tell its discovery state (${(e as Error).message}${/Unknown command/.test((e as Error).message) ? ': it is older than this CLI, run `machine cli update` and restart it' : ''})`, document: undefined };
  }
}

export async function runDiscovery(ctx: CommandContext): Promise<number> {
  const { rest, fail, emit, configDir, out } = ctx;
  const sub = rest[0] ?? 'view';
  if (!['view', 'enable', 'disable', 'scan'].includes(sub)) {
    return usageFail(ctx, problem(`unknown discovery command "${sub}".`, 'machine discovery --help', `use one of ${SUBS}`));
  }
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem(`discovery ${sub}`, '', undefined, rest[1], 'see `machine discovery --help`'));
  }

  if (sub === 'scan') {
    return runScan(ctx);
  }

  if (sub === 'disable') {
    writeDiscoveryMode(configDir, 'off');
    emit({ mode: 'off' }, '[ok] discovery is off: the daemon stops answering scans within 2 s, even during `machine admin invite` (turn it on again: machine discovery enable)\n');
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
    if (plan.active.length === 0) {
      out.warn('no interface is usable now: discovery stays on and starts when one is up');
    }
    if (platform !== 'win32') {
      out.detail('discovery: network category not detectable on this OS: the interfaces above are information only, a hotel or office network is not recognised');
    }
    emit(
      { mode: 'on', active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped, platform },
      `[ok] discovery is on: UDP ${DISCOVERY_PORT}, the daemon applies it within 2 s\n` +
        `interfaces: ${listActive(plan)}\n` +
        (plan.skipped.length > 0 ? `skipped: ${listSkipped(plan).join('; ')}\n` : '') +
        `firewall: ${firewallNote(platform)}\n`,
    );
    return EXIT.ok;
  }

  // view
  const running = await daemonLine(ctx);
  const headline =
    running?.line ??
    (plan.active.length === 0
      ? `discovery: ${mode}, nothing active (${mode === 'off' ? 'turned off; ' : plan.skipped.length > 0 ? 'see the skipped interfaces below; ' : ''}machine discovery enable to force it)`
      : `discovery: ${mode}, would use ${listActive(plan)}; the daemon is not running, so nothing listens`);
  // The setting file and the active list are facts of the log; the headline already carries the state.
  out.detail(`discovery: mode ${mode} (setting file ${configDir}/discovery.json${mode === 'auto' ? ', absent or auto' : ''}); active: ${listActive(plan)}`);
  emit(
    { mode, active: plan.active.map((a) => ({ name: a.name, address: a.address })), skipped: plan.skipped, daemon: running === undefined ? { running: false } : { running: true, ...(running.document as object) } },
    `${headline}\n` +
      (plan.skipped.length > 0 ? `skipped: ${listSkipped(plan).join('; ')}\n` : '') +
      (running === undefined ? 'daemon: not running (discovery listens only while the daemon runs: machine startup enable)\n' : ''),
  );
  return EXIT.ok;
}

async function runScan(ctx: CommandContext): Promise<number> {
  const { fail, emit, io, configDir, out } = ctx;
  let found: Awaited<ReturnType<typeof realScan>>;
  try {
    found = await (io.discoveryScan ?? realScan)();
  } catch (e) {
    return fail(`${(e as Error).message}`);
  }
  let enrolled: string[] = [];
  try {
    enrolled = loadNetwork(configDir, Math.floor(Date.now() / 1000)).directory.machines().map((m) => m.name);
  } catch (e) {
    out.warn(`the enrolled peers could not be read (${(e as Error).message}): the list of machines that did not answer is not shown`);
  }
  if (found.candidates.length === 0) {
    out.detail(`discovery scan: possible causes: no machine of the network is showing a PIN (discovery answers while \`machine admin invite\` has a window open, or all the time after \`machine discovery enable\` there; its daemon must run), UDP ${DISCOVERY_PORT} is blocked by a firewall, the Wi-Fi isolates clients, or the other machine is on another network`);
    return out.fail(`no machine answered the scan of the LAN (3 s)${enrolled.length > 0 ? `; enrolled peers not heard: ${enrolled.join(', ')}` : ''}`, `run \`machine admin invite\` (or \`machine discovery enable\`) on the other machine, with its daemon running, then scan again; still nothing: allow UDP ${DISCOVERY_PORT} in its firewall`, EXIT.failure);
  }
  const answered = new Set(found.candidates.map((c) => c.name));
  const notAnswered = enrolled.filter((n) => !answered.has(n));
  const width = Math.max(...found.candidates.map((c) => c.name.length));
  emit(
    { machines: found.candidates, omitted: found.omitted, notAnswered },
    `${found.candidates.map((c) => `${c.name.padEnd(width)}  ${c.host}:${c.port}  key ${c.fingerprint}`).join('\n')}\n` +
      (found.omitted > 0 ? `${found.omitted} more answered and are not shown (at most 2 per address, 16 in all)\n` : '') +
      (notAnswered.length > 0 ? `did not answer: ${notAnswered.join(', ')}\n` : '') +
      'keys are announced by the machines themselves, not verified\n',
  );
  if (notAnswered.length > 0) {
    out.detail('discovery scan: a peer that did not answer has discovery off or blocked, is asleep, or is on another network');
  }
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
