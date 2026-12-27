// Why a signed policy is NOT in force on its target, once, for the page row and the daemon sentence (allow-flow-ux.md, T2). One table: cause -> line -> next step -> action.
// Pure: no I/O. The daemon writes the sentence with `deliveryFailureSentence`; the page reads it back with `parseDeliveryFailure` and shows the line and the action IN the row
// (never "See Details"). An action is only offered when it can work in that state: Retry delivery needs a policy the daemon kept (offline, asleep); a document refused as
// stale-base would be refused again, so it offers "Reload and allow again" instead.

export const DELIVERY_FAILURE_KINDS = ['offline', 'asleep', 'refused', 'stale-base', 'relay-refused', 'no-route'] as const;
export type DeliveryFailureKind = (typeof DELIVERY_FAILURE_KINDS)[number];

export type DeliveryAction = { kind: 'retry'; label: 'Retry delivery' } | { kind: 'allow-again'; label: 'Reload and allow again' } | { kind: 'copy-command'; label: 'Copy command'; command: string };

export interface DeliveryFailureFacts {
  kind: DeliveryFailureKind;
  /** Name of the target. */
  machine: string;
  /** The version that was signed. */
  version: number;
  /** The cause as the transport or the target said it (bounded and made printable here). */
  cause: string;
  /** The version the target holds (stale-base). */
  remoteVersion?: number;
  /** The version the signed policy was edited from (stale-base). */
  baseVersion?: number;
  /** The reason code of a refusal of the target (`install-refused`, `unverified`, ...). */
  reason?: string;
  /** The command that sends the recorded policy again (relay-refused, no-route). */
  command?: string;
}

export interface DeliveryFailureView {
  kind: DeliveryFailureKind;
  machine: string;
  version: number;
  /** ONE plain sentence: the cause and what it means for the policy. */
  line: string;
  /** What to do next, one sentence. */
  next: string;
  action: DeliveryAction;
  /** The technical cause, for the Details fold only. */
  cause: string;
  remoteVersion?: number;
  command?: string;
}

const MAX_CAUSE = 300;
const printable = (text: string): string => {
  const clean = text.replace(/[^\x20-\x7e]/g, '?').replace(/\s+/g, ' ').trim();
  return clean.length <= MAX_CAUSE ? clean : `${clean.slice(0, MAX_CAUSE - 3)}...`;
};

/** The wake wording of the CLI (deliveryWake / wakeConnect): a target that was woken or that a wake packet did not wake is asleep, not just offline. */
const WAKE_WORDS = /Wake-on-LAN|magic packet|was woken|wake packet/i;

/** A target that could not be dialled: asleep when the cause says a wake was tried, else offline. */
export function offlineKindOf(cause: string | undefined): 'offline' | 'asleep' {
  return cause !== undefined && WAKE_WORDS.test(cause) ? 'asleep' : 'offline';
}

const refreshCommand = (machine: string): string => `machine admin policy refresh ${machine}`;

/** The row of the table for these facts. Throws when the facts cannot make an action that works (a copy action without its command). */
export function deliveryFailureOf(f: DeliveryFailureFacts): DeliveryFailureView {
  const { machine: m } = f;
  const base = { kind: f.kind, machine: m, version: f.version, cause: printable(f.cause), ...(f.remoteVersion !== undefined ? { remoteVersion: f.remoteVersion } : {}) };
  const needCommand = (): string => {
    if (f.command === undefined || f.command === '') {
      throw new Error(`a delivery failure of kind ${f.kind} offers Copy command, which needs the command that sends the recorded policy again: none was given`);
    }
    return f.command;
  };
  switch (f.kind) {
    case 'offline':
      return { ...base, line: `${m} is offline: signed, not delivered`, next: 'It gets the policy when you press Retry delivery while it is online.', action: { kind: 'retry', label: 'Retry delivery' } };
    case 'asleep':
      return { ...base, line: `${m} did not wake: signed, not delivered`, next: 'Wake it (power or keyboard), then press Retry delivery.', action: { kind: 'retry', label: 'Retry delivery' } };
    case 'stale-base':
      return {
        ...base,
        line: `${m} changed after it was read${f.remoteVersion !== undefined ? ` (it is at version ${f.remoteVersion})` : ''}: nothing is in force`,
        next: 'Allow it again: the page reads its policy first, so the new signature builds on the current one.',
        action: { kind: 'allow-again', label: 'Reload and allow again' },
      };
    case 'refused': {
      const command = f.command ?? refreshCommand(m);
      return { ...base, command, line: `${m} refused the policy${f.reason !== undefined ? ` (${f.reason})` : ''}: nothing is in force`, next: `Read what it holds with this command, then allow again.`, action: { kind: 'copy-command', label: 'Copy command', command } };
    }
    case 'relay-refused': {
      const command = needCommand();
      return { ...base, command, line: `The relay did not store the policy for ${m}: signed, not delivered`, next: 'Send it again with this command; it is safe to run twice.', action: { kind: 'copy-command', label: 'Copy command', command } };
    }
    case 'no-route': {
      const command = needCommand();
      return { ...base, command, line: `${m} could not be reached and no relay keeps the policy: signed, not delivered`, next: `Run this command once ${m} is online; it is safe to run twice.`, action: { kind: 'copy-command', label: 'Copy command', command } };
    }
  }
}

/**
 * The sentence the daemon answers for a delivery that failed (offline and asleep have their own result, not an error: `delivery: 'offline'`). It is the error text the page receives, and
 * `parseDeliveryFailure` reads it back: change one, the test of the other fails.
 */
export function deliveryFailureSentence(f: DeliveryFailureFacts): string {
  const m = f.machine;
  const cause = printable(f.cause);
  switch (f.kind) {
    case 'stale-base':
      return `the policy is signed (version ${f.version}) and was refused by "${m}" as stale-base: "${m}" is at version ${f.remoteVersion ?? 0}, this one was edited from version ${f.baseVersion ?? f.version - 1}. Nothing is in force on "${m}" and the pending copy was dropped: reload the page and allow it again`;
    case 'refused':
      return `the policy is signed (version ${f.version}) and kept pending, NOT in force: "${m}" refused the document (${f.reason ?? 'refused'}): ${cause}. Nothing is in force on "${m}"; run \`${f.command ?? refreshCommand(m)}\` to read what it holds`;
    case 'relay-refused':
      return `the policy is signed (version ${f.version}) and kept pending, NOT in force, but the relay did not store it for "${m}": ${cause}. Run \`${f.command ?? ''}\` to send it again; it is safe to run again`;
    case 'no-route':
      return `the policy is signed (version ${f.version}) and kept pending, NOT in force, but "${m}" could not be reached directly (${cause}) and this machine has no relay to keep it for later. Run \`${f.command ?? ''}\` when "${m}" is online; it is safe to run again`;
    case 'offline':
    case 'asleep':
      throw new Error(`a failure of kind ${f.kind} is a result (delivery: offline), not an error sentence`);
  }
}

const VERSION = /the policy is signed \(version (\d+)\)/;

/** Reads back what `deliveryFailureSentence` wrote; undefined for any other text (the caller then shows its own message, never a guess). */
export function parseDeliveryFailure(message: string): DeliveryFailureView | undefined {
  const v = VERSION.exec(message);
  if (v === null) {
    return undefined;
  }
  const version = Number(v[1]);
  const stale = /was refused by "([^"]+)" as stale-base: "[^"]+" is at version (\d+), this one was edited from version (\d+)\./.exec(message);
  if (stale !== null) {
    return deliveryFailureOf({ kind: 'stale-base', machine: stale[1] as string, version, cause: 'stale-base', remoteVersion: Number(stale[2]), baseVersion: Number(stale[3]) });
  }
  const refused = /NOT in force: "([^"]+)" refused the document \(([^)]*)\): (.*?)\. Nothing is in force on "[^"]+"; run `([^`]+)` to read/.exec(message);
  if (refused !== null) {
    return deliveryFailureOf({ kind: 'refused', machine: refused[1] as string, version, reason: refused[2] as string, cause: refused[3] as string, command: refused[4] as string });
  }
  const relay = /but the relay did not store it for "([^"]+)": (.*?)\. Run `([^`]+)` to send it again/.exec(message);
  if (relay !== null) {
    return deliveryFailureOf({ kind: 'relay-refused', machine: relay[1] as string, version, cause: relay[2] as string, command: relay[3] as string });
  }
  const route = /but "([^"]+)" could not be reached directly \((.*?)\) and this machine has no relay to keep it for later\. Run `([^`]+)` when/.exec(message);
  if (route !== null) {
    return deliveryFailureOf({ kind: 'no-route', machine: route[1] as string, version, cause: route[2] as string, command: route[3] as string });
  }
  return undefined;
}

