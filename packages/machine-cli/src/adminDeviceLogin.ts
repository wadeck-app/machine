import { unlinkSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { adminLogin } from './adminApprove.js';
import type { Timing } from './cliTypes.js';
import { NotInitializedError } from './errors.js';
import { readMachine } from './identity.js';
import { FULL_ACCESS_WARNING, FULL_PAIRING_PARAGRAPH, fullPairingFix, machineAdminUnsupportedAdvice } from './adminAccess.js';
import { deviceLoginScreen } from './adminLoginScreen.js';
import { awaitDeviceApproval, deviceLabel, MAX_DEVICE_LOGIN_SECONDS, printable } from './join.js';
import { PromptTimeoutError } from './prompt.js';
import { AccessLoginUnsupportedError, createRelayClient, normalizeRelayUrl, type RelayClient } from './relayClient.js';
import { readRelayAdminConfig, readRelayConfig, relayAdminFile, relayFile, writeRelayAdminConfig, writeRelayConfig } from './relayStore.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `machine admin login` without a code and the login step of `machine setup` (decision 59, which replaces decision 58): the admin confirms ONE
// request in the relay console (nothing to copy) and gets a token of the `machine-admin` scope: everything a machine token may do, plus approving
// machines, and it cannot manage tokens. A relay that predates the scope answers 400 invalid_body: this fails loudly and never falls back to full
// access by itself. A full-access token is an explicit opt-in (`--full-access`), and the pairing code stays the script path.

/** The label of the admin request: names the machine and tells it from the machine's own token in the console ("desktop admin" next to "desktop"). */
export const adminLoginLabel = (machineName: string): string => `${deviceLabel(machineName).slice(0, 58).trim()} admin`;

/** The person cannot be asked the pairing code (no terminal): the message is the cause, `fix` the exact command to run, `detail` the longer text (the command log). */
export class AdminLoginInputError extends Error {
  constructor(
    message: string,
    readonly fix: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'AdminLoginInputError';
  }
}

export interface AdminConsoleLoginOptions {
  relayUrl: string;
  force: boolean;
  /** The machine name or the computer name: it goes in the label of the request. */
  name: string;
  timing: Timing;
  /** Human text (stdout, or stderr with --json). */
  say: (text: string) => void;
  /** Asks for the pairing code, only for `--full-access` on a relay that does not support the full-access login (absent: that fallback is not offered). */
  askPairingCode?: () => Promise<string>;
  /** How to start over, for the end of every error (default: run `machine admin login` again). */
  restart?: string;
  /** The access asked for: "machine-admin" (default) or "full" (the explicit `--full-access` opt-in). */
  access?: 'machine-admin' | 'full';
  /**
   * `machine setup` on a machine that holds no relay token yet: the SAME token is also the relay token of this machine (relay.json), so that ONE
   * confirmation does both. The label is then the machine name. The token is never printed.
   */
  asMachineToken?: boolean;
  /** `machine setup`: the advice of a relay that predates the scope also says how the setup goes on. */
  setup?: boolean;
  client?: RelayClient;
  now?: () => Date;
  /**
   * Called once the relay started the request, before the wait: the page of the module shows the code to compare from it (the CLI prints the same text through `say`).
   * Never carries the device code or the token.
   */
  onStarted?: (info: AdminLoginStarted) => void;
}

/** What a caller needs to tell the admin which request to confirm in the relay console. */
export interface AdminLoginStarted {
  relayUrl: string;
  label: string;
  userCode: string;
  verificationUrl: string;
  /** The lifetime of the code (the wait is bounded by the same number). */
  expiresInSeconds: number;
}

export interface AdminConsoleLoginResult {
  relayUrl: string;
  label: string;
  /** True when a pairing code was used (`--full-access` on a relay that does not support the full-access login). */
  viaPairingCode: boolean;
  /** Scopes of the saved admin token: ["machine-admin"], or null for a full-access token. */
  scopes: string[] | null;
}

export async function adminLoginByConsole(configDir: string, o: AdminConsoleLoginOptions): Promise<AdminConsoleLoginResult> {
  const relayUrl = normalizeRelayUrl(o.relayUrl);
  const access = o.access ?? 'machine-admin';
  // Before anything is sent.
  if (readRelayAdminConfig(configDir) !== undefined && !o.force) {
    throw new Error(`this machine already holds an admin relay token (${relayAdminFile(configDir)}): pass --force to replace it (the old token is then forgotten, not revoked: revoke it in the relay console)`);
  }
  if (o.asMachineToken === true && readRelayConfig(configDir) !== undefined) {
    throw new Error(`internal: this machine already holds a relay token (${relayFile(configDir)}), it must not be replaced by the admin login: nothing was sent`);
  }
  const client = o.client ?? createRelayClient({ baseUrl: relayUrl });
  const label = o.asMachineToken === true ? deviceLabel(o.name) : adminLoginLabel(o.name);
  let started;
  try {
    started = await client.deviceLoginStart(label, access);
  } catch (e) {
    if (e instanceof AccessLoginUnsupportedError) {
      // Full access was asked explicitly: the pairing code is the way for a relay that predates it (said loudly).
      if (e.access === 'full') {
        return await pairingFallback(configDir, o, relayUrl, client, e);
      }
      // Never a silent fallback to full access: the explicit choices are named.
      throw new AccessLoginUnsupportedError({
        status: e.status,
        ...(e.code !== undefined ? { code: e.code } : {}),
        ...(e.humanText !== undefined ? { humanText: e.humanText } : {}),
        access: e.access,
        pendingRequest: e.pendingRequest,
        message: `${getErrorMessage(e)}. The ${machineAdminUnsupportedAdvice({ relay: relayUrl, ...(o.setup === true ? { setup: true } : {}) })}`,
      });
    }
    throw e;
  }

  const minutes = Math.max(1, Math.round(Math.min(started.expiresIn, MAX_DEVICE_LOGIN_SECONDS) / 60));
  o.onStarted?.({ relayUrl, label, userCode: printable(started.userCode), verificationUrl: printable(started.verificationUrl), expiresInSeconds: Math.min(started.expiresIn, MAX_DEVICE_LOGIN_SECONDS) });
  o.say(deviceLoginScreen({ relayUrl, label, userCode: printable(started.userCode), verificationUrl: printable(started.verificationUrl), minutes, access, asMachineToken: o.asMachineToken === true }));
  const restart = o.restart ?? 'run `machine admin login` again for a new code';
  const polled = await awaitDeviceApproval({ client, started, access, timing: o.timing, say: o.say, restart });
  // `machine setup` says it once, with the token saved (one line instead of two).
  if (o.setup !== true) {
    o.say(access === 'full' ? '[ok] full access approved\n' : '[ok] machine admin access approved\n');
  }
  const claimedAt = (o.now?.() ?? new Date()).toISOString();
  const config = { relayUrl, token: polled.token, label: polled.label, claimedAt };
  const lost = (why: string, where: string): Error =>
    new Error(`the relay delivered the token but it could not be saved (${why}): ${where}. Revoke "${printable(polled.label)}" in the relay console (Tokens), then ${restart}`);
  // One token, two files when it is also the machine token: the daemon reads relay.json, the admin commands read relay-admin.json.
  // relay.json goes first and is taken back when the admin file cannot be written: a half-done login must not leave a machine token that
  // makes the next run stop on "this machine already holds a relay token".
  let relayWritten = false;
  try {
    if (o.asMachineToken === true) {
      writeRelayConfig(configDir, config, false);
      relayWritten = true;
    }
    writeRelayAdminConfig(configDir, config, o.force);
  } catch (e) {
    const why = (e as Error).message;
    if (!relayWritten) {
      throw lost(why, 'nothing was kept on this machine, the token is lost');
    }
    try {
      unlinkSync(relayFile(configDir));
    } catch (undo) {
      throw lost(why, `the token is STILL in ${relayFile(configDir)} (it could not be taken back: ${(undo as Error).message}); delete that file`);
    }
    throw lost(why, 'nothing was kept on this machine (relay.json was removed again), the token is lost');
  }
  if (access === 'full') {
    o.say(`${FULL_ACCESS_WARNING}\n`);
  }
  return { relayUrl, label: polled.label, viaPairingCode: false, scopes: polled.scopes };
}

/** `--full-access` on a relay older than the full-access login: said as a warning, never silently, then the pairing code is asked. */
async function pairingFallback(configDir: string, o: AdminConsoleLoginOptions, relayUrl: string, client: RelayClient, why: AccessLoginUnsupportedError): Promise<AdminConsoleLoginResult> {
  o.say('[warn] this relay does not support the full-access login yet; falling back to a pairing code (tell the relay owner to update the relay)\n');
  if (why.pendingRequest) {
    o.say(`[warn] the relay started another login named "${o.asMachineToken === true ? deviceLabel(o.name) : adminLoginLabel(o.name)}" instead: deny that request in the relay console (Tokens), it must not be approved\n`);
  }
  o.say(`\n${FULL_PAIRING_PARAGRAPH}\n\n`);
  let code: string;
  try {
    if (o.askPairingCode === undefined) {
      throw new Error('this command cannot ask a question');
    }
    code = (await o.askPairingCode()).trim();
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new AdminLoginInputError(
      `no pairing code could be asked (${(e as Error).message}): this relay does not support the full-access login yet.`,
      `machine admin login <pairing-code> --relay ${relayUrl}${o.force ? ' --force' : ''}`,
      `this relay does not support the full-access login yet, so pass a pairing code: ${fullPairingFix({ relay: relayUrl, ...(o.force ? { force: true } : {}) })}`,
    );
  }
  if (code.length === 0 || code.length > 32) {
    throw new AdminLoginInputError('the pairing code is empty or longer than 32 characters.', `machine admin login <pairing-code> --relay ${relayUrl}${o.force ? ' --force' : ''}`, 'copy the code again from the relay console');
  }
  // Only reached with --full-access (the explicit opt-in), so a full-access pairing is accepted here.
  const login = await adminLogin(configDir, { code, relayUrl, force: o.force, client, fullAccess: true, ...(o.now ? { now: o.now } : {}) });
  if (login.scopes === null) {
    o.say(`${FULL_ACCESS_WARNING}\n`);
  }
  return { relayUrl: login.relayUrl, label: login.label, viaPairingCode: true, scopes: login.scopes };
}

/** The name for the label: this machine's name when it has an identity, else the computer name (`machine admin login` works without one). */
export function adminLoginName(configDir: string, hostname: () => string = osHostname): string {
  try {
    return readMachine(configDir).name;
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return hostname().split('.')[0]?.toLowerCase() || 'machine';
    }
    throw e;
  }
}

