import type { DeliveryMachine } from './approvalResult.js';

// What the result dialog says of a delivery of documents (admin-ui.md, "Result and progress UX"): ONE sentence, a tone that is plain unless something needs attention, and a
// list of ONLY the machines that need attention (state failed, or a refusal). A machine whose direct connection failed but whose documents wait in the relay inbox is not
// attention: it installs them at its next check, and it is named in the sentence. With NO relay, a machine that cannot be reached is `offline`: signed and recorded here, not delivered yet (attention, a warning).

export type OutcomeTone = 'plain' | 'warning' | 'danger';

/** One machine that needs attention, read as a sentence: "<machine> <what>. <fix>" ("thinkcentre was not told: ..."). The fix may hold a `command` between backticks (shown in monospace). */
export interface AttentionLine {
  machine: string;
  what: string;
  fix: string;
  /** The terminal command of the fix, when the fix is the terminal (no page retry): the dialog offers to copy it. */
  command?: string;
  /** `offline`: the row carries the Offline Badge (the machine cannot be reached and no relay keeps the documents). Absent for every other line. */
  state?: 'offline';
}

export interface DeliveryOutcome {
  sentence: string;
  tone: OutcomeTone;
  attention: AttentionLine[];
  /** The machines whose documents wait in the relay inbox (no direct connection when sent): not attention. */
  waitingNames: string[];
  /** The machines that took the documents directly. */
  deliveredCount: number;
  /** The raw report is offered only when something needs attention (it holds the causes). */
  showDetails: boolean;
}

export interface OutcomeInput {
  /** `failed`: the daemon could not be asked (no machine list). */
  status: 'delivered' | 'partial' | 'failed' | 'none';
  machines: DeliveryMachine[];
  /** What was done, said first ("\"a\" is now \"b\"."). Alone for `none` when given. */
  said?: string;
  /** The page can send the documents again (the "Retry delivery" action exists). */
  retry: boolean;
  /** The terminal command that sends them again; the fix when there is no page retry. */
  retryCommand?: string;
  /** One clause that explains the command when it looks odd (`machine admin rename box box`). */
  commandNote?: string;
  /** A revoked machine that could not be removed from the relay (its name). */
  notRemoved?: string;
}

/** The codes of a machine that ANSWERED with a refusal: its document is in the relay inbox as a fallback, but it will not install what it refused. */
const REFUSAL = new Set(['refused', 'peer-too-old', 'unexpected-answer']);

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const stripDot = (s: string): string => s.trim().replace(/\.+$/, '');

function whatOf(m: DeliveryMachine): string {
  const cause = m.cause !== undefined && m.cause.trim() !== '' ? stripDot(m.cause) : undefined;
  if (m.state === 'failed') {
    const why = cause ?? stripDot(m.reason);
    return why === '' ? 'was not told' : `was not told: ${why}`;
  }
  if (m.code === 'peer-too-old') {
    return `is too old to take the documents${cause === undefined ? '' : ` (${cause})`}`;
  }
  if (m.code === 'unexpected-answer') {
    return `answered in a way this page does not understand${cause === undefined ? '' : ` (${cause})`}`;
  }
  return `refused the documents (${cause ?? 'the cause is in Details'})`;
}

/** A machine a RETRY could not reach either: the daemon says so in its reason ("still offline: ..."), the page repeats it. */
const stillOffline = (m: DeliveryMachine): boolean => /^still offline/i.test(m.reason);

export function describeOutcome(input: OutcomeInput): DeliveryOutcome {
  const { status, machines, said, retry, retryCommand, commandNote, notRemoved } = input;
  const command = retryCommand !== undefined && retryCommand !== '' ? retryCommand : undefined;
  // "use "Retry delivery"" when the page can, else the terminal command (with its note), else the raw report.
  const retryClause = retry ? 'use "Retry delivery"' : command !== undefined ? `run \`${command}\` in a terminal` : 'see Details';
  const noteTail = !retry && command !== undefined && commandNote !== undefined && commandNote !== '' ? ` ${commandNote}` : '';
  const commandOf = !retry ? command : undefined;
  const line = (machine: string, what: string, fix: string): AttentionLine => (commandOf === undefined ? { machine, what, fix } : { machine, what, fix, command: commandOf });
  const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  const prefix = said === undefined || said === '' ? '' : `${said} `;

  if (status === 'none') {
    return { sentence: said === undefined || said === '' ? 'No other machine to tell.' : said, tone: 'plain', attention: [], waitingNames: [], deliveredCount: 0, showDetails: false };
  }
  if (status === 'failed' || (status === 'partial' && machines.length === 0 && notRemoved === undefined)) {
    const asked = status === 'failed';
    return {
      sentence: `${prefix}${asked ? 'The other machines were NOT told.' : 'Some machines were NOT told.'}`,
      tone: 'danger',
      attention: [line(asked ? 'Every other machine' : 'Some machines', asked ? 'was not told: the daemon could not be asked' : 'were not told', `${capital(retryClause)}.${noteTail}`)],
      waitingNames: [],
      deliveredCount: 0,
      showDetails: true,
    };
  }

  const delivered = machines.filter((m) => m.state === 'delivered');
  const waiting = machines.filter((m) => m.state === 'inbox' && !REFUSAL.has(m.code));
  const refused = machines.filter((m) => m.state === 'inbox' && REFUSAL.has(m.code));
  const lost = machines.filter((m) => m.state === 'failed');
  // No relay keeps the documents of a machine that cannot be reached: the decision stands here, the machine does not have it yet (not a failure, not "waiting in an inbox").
  const offline = machines.filter((m) => m.state === 'offline');
  const attention: AttentionLine[] = [];
  for (const m of offline) {
    attention.push({ ...line(m.name, `is ${stillOffline(m) ? 'still ' : ''}offline: signed and recorded here, not delivered yet`, `${capital(retryClause)} while it is online.${noteTail}`), state: 'offline' });
  }
  for (const m of [...refused, ...lost]) {
    const fix = m.state === 'failed' ? `${capital(retryClause)}.${noteTail}` : `${m.code === 'peer-too-old' ? 'Update that machine' : m.code === 'unexpected-answer' ? 'Check that machine runs the same version' : 'Fix the cause on that machine'}, then ${retryClause}.${noteTail}`;
    attention.push(line(m.name, whatOf(m), fix));
  }
  if (notRemoved !== undefined) {
    attention.push(line(notRemoved, 'was not removed from the relay', `${capital(retryClause)}.${noteTail}`));
  }

  const names = (list: DeliveryMachine[]): string => list.map((m) => m.name).join(', ');
  const parts: string[] = [];
  if (attention.length === 0 && waiting.length === 0) {
    parts.push(delivered.length === 1 ? `${names(delivered)} took the documents` : `All ${delivered.length} machines took the documents`);
  } else {
    if (delivered.length > 0) {
      parts.push(`${delivered.length} ${plural(delivered.length, 'machine', 'machines')} took the documents`);
    } else if (waiting.length === 0 && (refused.length > 0 || lost.length > 0)) {
      parts.push('No machine took the documents');
    }
    if (waiting.length > 0) {
      const many = waiting.length > 1;
      parts.push(`${names(waiting)} ${many ? 'have' : 'has'} the documents waiting in the relay inbox (no direct connection when sent: ${many ? 'they install them at their' : 'it installs them at its'} next check)`);
    }
    const refusing = refused.filter((m) => m.code === 'refused');
    const unable = refused.filter((m) => m.code !== 'refused');
    if (refusing.length > 0) {
      parts.push(`${names(refusing)} refused the documents`);
    }
    if (unable.length > 0) {
      parts.push(`${names(unable)} could not take the documents`);
    }
    if (offline.length > 0) {
      parts.push(`${names(offline)} ${offline.length > 1 ? 'are' : 'is'} ${offline.every(stillOffline) ? 'still ' : ''}offline: signed and recorded here, not delivered yet`);
    }
    if (lost.length > 0) {
      parts.push(`${names(lost)} did not get the documents`);
    }
    if (notRemoved !== undefined) {
      parts.push(`"${notRemoved}" was not removed from the relay`);
    }
  }
  const sentence = `${prefix}${parts.join('; ')}.`;

  // Nothing reached any machine, though some had to be told: the danger tone. A revocation that only fails to clean the relay is a warning.
  const nothingTaken = machines.length > 0 && delivered.length === 0 && waiting.length === 0 && (refused.length > 0 || lost.length > 0);
  const tone: OutcomeTone = attention.length === 0 ? 'plain' : nothingTaken ? 'danger' : 'warning';
  return { sentence, tone, attention, waitingNames: waiting.map((m) => m.name), deliveredCount: delivered.length, showDetails: attention.length > 0 };
}

/** True for a machine whose documents wait in the relay inbox because the direct connection failed (not a refusal). */
export const isWaiting = (m: DeliveryMachine): boolean => m.state === 'inbox' && !REFUSAL.has(m.code);

/** What every flow keeps of a delivery, for the dialog to say it (the same shape for approve, revoke, rename and aliases). */
export interface DistributionLike {
  status: 'delivered' | 'partial' | 'failed' | 'none';
  machines: DeliveryMachine[];
  /** What was done, said first (empty when nothing). */
  said: string;
  /** `machine admin distribute <uuid>` and the like: the terminal way to finish the job. */
  retryCommand: string;
  /** A revoked machine that stays in the relay (its name). */
  notRemoved?: string;
}

/** The outcome of a distribution as the dialog shows it; `retry` says whether the page can send again, `commandNote` explains an odd terminal command. */
export function outcomeOf(distribution: DistributionLike, retry: boolean, commandNote?: string): DeliveryOutcome {
  return describeOutcome({
    status: distribution.status,
    machines: distribution.machines,
    said: distribution.said,
    retry,
    retryCommand: distribution.retryCommand,
    ...(commandNote === undefined ? {} : { commandNote }),
    ...(distribution.notRemoved === undefined ? {} : { notRemoved: distribution.notRemoved }),
  });
}

/**
 * Whether the page offers "Retry delivery": a document was not stored, or a machine ANSWERED with a refusal (older build, incompatible answer): the daemon keeps those documents
 * in memory so the same ones can go straight to the machine once it is fixed or updated. A machine that only waits in the relay inbox installs by itself; an offline machine (no relay) is delivered by the retry once it is online.
 */
export const canRetryFromPage = (distribution: Pick<DistributionLike, 'status' | 'machines'>): boolean =>
  distribution.status === 'partial' || distribution.status === 'failed' || distribution.machines.some((m) => (m.state === 'inbox' && REFUSAL.has(m.code)) || m.state === 'offline');
