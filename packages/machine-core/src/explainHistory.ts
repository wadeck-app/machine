import type { HistoryEntry, HistoryKind } from './requests.js';

// What an entry of the audit history means, in plain words (task #259): the sentence for the "What" column, a tone for the Kind badge and the tooltips (the raw
// event name, the reason and the fields of the line stay in the tooltip, never in the sentence). Pure, no I/O. Every sentence below comes from reading the code that
// WRITES the event (machine-cli peerService.ts, inboxLoop.ts, requestNotifier.ts, documentApply.ts, adminKeyCommand.ts, adminShareKey.ts, stores.ts, auditSegments.ts).
// An event or a reason this version has no sentence for is shown with its raw name, and the tooltip says so: nothing is hidden. ASCII only.

export type HistoryTone = 'default' | 'info' | 'success' | 'warning' | 'danger';

export interface HistoryExplanation {
  /** The sentence of the "What" column (also the text of `machine requests --history`). */
  text: string;
  /** The tooltip of the "What" cell: the raw event name, the reason and the fields of the line. Bounded. */
  title: string;
  /** The variant of the Kind badge. */
  tone: HistoryTone;
  /** The tooltip of the Kind badge: what that kind of entry is. */
  kindTitle: string;
}

export interface ExplainOptions {
  /** Names a machine by its uuid (the entries name the peer that SENT a line; `to`, `from` and `by` are uuids). */
  nameOf?: (uuid: string) => string | undefined;
}

export const HISTORY_KIND_TITLES: Record<HistoryKind, string> = {
  run: 'A command another machine asked this one to run, and what became of it',
  refused: 'A request this machine refused: nothing ran',
  session: 'Something about a connection with a machine, a request that waits, or the daemon itself',
  document: 'A signed document of the admin (policy, revocation, registration, key copy) received, installed or refused',
};

// 600 characters at most with the "..." that `printable` adds.
const TITLE_MAX = 590;

type Tone = HistoryTone;
interface Said {
  text: string;
  tone: Tone;
}

const plural = (n: string | undefined, one: string, many: string): string => (n === '1' ? one : many);

/** Reasons of a `refused` entry: the sentence (after "Refused: ") and whether it points at something suspicious (danger). */
const REFUSED: Record<string, (who: string) => string | { text: string; tone: Tone }> = {
  'not-listed': () => 'the command is not on the allowed list',
  'no-policy': () => 'this machine has no policy yet, so nothing is allowed',
  'deny-listed': () => 'the command is blocked by the deny list',
  expired: () => 'an expiry stopped it (the allowed entry, or the request itself: check the clocks)',
  exhausted: () => 'the allowed entry has no call left',
  denied: () => 'the owner denied it',
  malformed: () => 'the request is not well formed',
  'bad-signature': () => ({ text: 'the signature does not match the registered key of the sender', tone: 'danger' }),
  'wrong-target': () => ({ text: 'the request is addressed to another machine', tone: 'danger' }),
  'source-mismatch': () => ({ text: 'the request claims to come from another machine than the one connected', tone: 'danger' }),
  replay: () => ({ text: 'this request was already received', tone: 'danger' }),
  'not-yet-valid': () => 'the request is dated in the future: check the clocks of both machines',
  'lifetime-too-long': () => 'the request is valid for longer than allowed',
  'predates-start': () => 'the request was issued before the daemon started: send it again',
  busy: () => 'this machine was too busy (the maximum of commands running, or too many recent requests): retry shortly',
  'hold-limit-peer': () => 'too many requests of this machine are already waiting for approval',
  'hold-limit-machine': () => 'too many requests are already waiting for approval on this machine',
  'unexpected-message': () => 'a message arrived on a connection whose request is waiting for approval',
  'unknown-message': (who) => `${who} sent a message this version does not know: update the machines (machine cli update)`,
  'rate-limited': (who) => `${who} sent too many messages in a minute`,
  'peer-revoked': () => 'this machine no longer trusts the sender (revoked or removed)',
  'internal-error': () => 'this machine failed while handling the request: nothing ran',
  'audit-unavailable': () => 'this machine cannot write its audit log: nothing was done',
  'cannot-record-call': () => 'the call could not be recorded: nothing ran',
  'cannot-run': () => 'the command could not be started',
  'unknown-alias': () => 'the command uses a command alias <@name> this machine does not know: define it with machine admin cmd-alias set <machine> <name> "<text>" (the alias is in the command below)',
  'invalid-alias': () => 'the command uses a command alias <@name> in a way that is not allowed (glued to other text, reserved form or too long): write <@name> as its own word',
  'cannot-be-allowed': () => 'the command text can never be allowed',
  'input-not-allowed': () => 'the input is not covered by the allowed entry',
  'input-too-large': () => 'the input is larger than the command accepts',
  'input-chars': () => 'the input holds characters that are never accepted',
  'input-format': () => 'the input does not have the declared format',
  'input-declaration-missing': () => 'the command needs a declared input rule (--stdin-format, --stdin-chars, --stdin-max)',
  'bad-ask': () => 'the --times, --for or --why of the request are not valid',
  'bad-input-declaration': () => 'the input rule declared with the request is not valid',
  'bad-wait': () => 'the wait of the request is not valid: the sender runs an incompatible version',
  'bad-notice': () => 'a request notice this version cannot read: the sender runs an incompatible version',
  'bad-deny': () => 'a denial this version cannot read: the sender runs an incompatible version',
  'bad-allow-set': () => 'a set of commands this version cannot read: the sender runs an incompatible version',
  'allow-set-too-large': () => 'a set of commands that is too large',
  'not-a-recipient': () => 'the sender is not in the notice-recipients list of this machine',
  'recipients-unreadable': () => 'this machine cannot read its notice-recipients list',
  'not-held': () => 'no request is waiting under that id',
  ambiguous: () => 'the id matches several waiting requests',
  'notice-store-unavailable': () => 'this machine cannot store request notices',
  'allow-sets-unavailable': () => 'this machine cannot keep sets of commands',
  // a replicated command (`machine distribute`) that did not run here (cmdApplier.ts)
  'unknown-proposer': () => 'the machine that submitted the command is not registered here',
  'invalid-command': () => 'the entry of the replicated log is not a command',
  'invalid-request': () => 'the request is not well formed',
  'not-queued': () => 'the message could not be queued for its actor',
};

/** Reasons of a document delivery. */
const DELIVERY: Record<string, string> = {
  'bad-deliver': 'a delivery this version cannot read: the sender runs an incompatible version',
  'not-enrolled': 'this machine has not pinned an admin key yet (finish machine join)',
  'invalid-admin-key': 'the admin key pinned on this machine is not valid',
  'unknown-version': 'it uses an envelope version this build does not read (update both machines)',
  unverified: 'it is not a valid document of this machine\'s admin (altered, signed by another key, or not a document)',
  'not-yet-valid': 'it is not valid yet',
  'waiting-predecessor': 'it waits for the version before it',
  'cannot-open': 'this machine cannot open it',
  'cannot-apply': 'this machine could not apply it',
  'rate-limited': 'too many documents in a minute',
};

const STOP_WHY: Record<string, string> = {
  command: 'a stop command, also used to restart it after an update',
  signal: 'the system asked the process to end (SIGTERM or SIGINT)',
  idle: 'it was idle for too long',
  error: 'it failed while starting',
  update: 'it was stopped for an update',
};
// "stopped on request" reads differently from "the system asked": the first part of the sentence per reason.
const STOP_LEAD: Record<string, string> = { command: 'The daemon was stopped on request', signal: 'The daemon was stopped', idle: 'The daemon stopped', error: 'The daemon stopped', update: 'The daemon was stopped' };

const NOTICE_END: Record<string, { text: string; tone: Tone }> = {
  allowed: { text: 'it was allowed', tone: 'success' },
  denied: { text: 'it was denied', tone: 'warning' },
  deadline: { text: 'nobody answered before its deadline', tone: 'warning' },
  disconnected: { text: 'the caller disconnected', tone: 'warning' },
  refused: { text: 'it was refused', tone: 'warning' },
  revoked: { text: 'the caller was revoked', tone: 'warning' },
};

const LIMITED: Record<string, string> = {
  'revocation-catchup-rate-limited': 'revocation catch-ups',
  'run-rate-limited': 'run requests',
  'requests-list-rate-limited': 'requests lists',
  'allow-set-rate-limited': 'allow-set frames',
  'document-delivery-rate-limited': 'documents',
  'carry-put-rate-limited': 'carried documents',
};

function printable(value: string, max: number): string {
  const text = value.length > max ? `${value.slice(0, max)}...` : value;
  return text.replace(/[^\x20-\x7e]/g, '?');
}

function callOf(h: HistoryEntry): string | undefined {
  return h.shell === undefined && h.command === undefined ? undefined : `${h.shell ?? '?'} "${h.command ?? '?'}"`;
}

/** The sentence of a run: unchanged since `machine requests` existed (`sh "ls" -> exit 0 in 1.5 s`). */
function sayRun(h: HistoryEntry): Said {
  const sent = `${h.shell ?? '?'} "${h.command ?? '?'}"`;
  const typed = h.template !== undefined ? ` [typed: ${h.template}]` : '';
  // A run that used a command alias: what it stood for when it ran (the audit line holds it), after the command as sent.
  const call = h.expanded !== undefined ? `${sent} = ${h.expanded}` : sent;
  if (h.outcome === 'completed') {
    const exit = h.exitCode === null || h.exitCode === undefined ? 'none' : String(h.exitCode);
    const text = `${call} -> exit ${exit}${h.timedOut ? ' (timed out)' : ''}${h.durationMs !== undefined ? ` in ${(h.durationMs / 1000).toFixed(1)} s` : ''}${typed}`;
    return { text, tone: h.exitCode === 0 && h.timedOut !== true ? 'success' : 'warning' };
  }
  if (h.outcome === 'failed') {
    return { text: `${call} -> could not run${h.error !== undefined ? `: ${h.error}` : ''}${typed}`, tone: 'danger' };
  }
  return { text: `${call} -> accepted, no completion in the log (crash or cut)${typed}`, tone: 'warning' };
}

export function explainHistory(h: HistoryEntry, options: ExplainOptions = {}): HistoryExplanation {
  const facts = h.facts ?? {};
  const shortOf = (uuid: string): string => options.nameOf?.(uuid) ?? uuid.slice(0, 8);
  const who = h.peerName ?? (h.peer === undefined ? 'A machine' : shortOf(h.peer));
  const call = callOf(h);
  const known = { value: true };
  const said = say();

  function say(): Said {
    if (h.event === 'admin-action-failed' && h.adminLine !== undefined) {
      return { text: h.adminLine, tone: 'danger' };
    }
    if (h.kind === 'run') {
      return sayRun(h);
    }
    if (h.kind === 'refused') {
      return sayRefused();
    }
    return sayEvent();
  }

  function sayRefused(): Said {
    if (h.reason === undefined) {
      return { text: 'Refused: no reason in the log', tone: 'warning' };
    }
    const entryFor = REFUSED[h.reason];
    const reason = entryFor === undefined ? undefined : entryFor(who);
    if (reason === undefined) {
      known.value = false;
    }
    const sentence = reason === undefined ? h.reason : typeof reason === 'string' ? reason : reason.text;
    const tone: Tone = typeof reason === 'object' ? reason.tone : 'warning';
    return { text: `Refused: ${sentence}${call !== undefined ? `: ${call}` : ''}${h.detail !== undefined ? ` (${h.detail})` : ''}`, tone };
  }

  function sayEvent(): Said {
    const kindWord = facts['kind'] !== undefined ? `${facts['kind']} ` : '';
    const docWord = `A ${kindWord}document`;
    const recipient = facts['recipientName'] ?? 'a machine';
    switch (h.event) {
      case 'daemon-started':
        // Written before the FIRST HOLD of a daemon process (peerService startMarked), not when the process starts.
        return { text: 'A new daemon run began: requests held before it are gone', tone: 'info' };
      case 'daemon-stopping': {
        const why = h.reason === undefined ? undefined : STOP_WHY[h.reason];
        if (h.reason !== undefined && why === undefined) {
          known.value = false;
        }
        const lead = h.reason === undefined ? 'The daemon was stopped' : (STOP_LEAD[h.reason] ?? 'The daemon was stopped');
        const reason = h.reason === undefined ? '' : ` (${why ?? h.reason})`;
        const cut = facts['holds'] !== undefined && facts['running'] !== undefined ? `: it cut ${facts['holds']} held request(s) and ${facts['running']} running command(s)` : '';
        // `command` reads "on request (a stop command, ...)"; the others read "the system asked...".
        const text = h.reason === 'command' ? `${lead}${reason}${cut}` : why !== undefined ? `${lead}: ${why}${cut}` : `${lead}${reason}${cut}`;
        return { text, tone: 'warning' };
      }
      case 'session-closed':
        if (h.reason === 'peer-revoked') {
          return { text: `The connection with ${who} was closed: this machine no longer trusts it (revoked or removed)`, tone: 'warning' };
        }
        if (h.reason === 'too-many-refusals') {
          return { text: `The connection with ${who} was closed after ${facts['refusals'] ?? 'too many'} refused messages`, tone: 'warning' };
        }
        if (h.reason !== undefined) {
          known.value = false;
        }
        return { text: `The connection with ${who} was closed${h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'warning' };
      case 'session-error':
        return { text: `The connection with ${who} broke${facts['error'] !== undefined ? `: ${facts['error']}` : ''}`, tone: 'danger' };
      case 'revocation-catchup': {
        const n = facts['lists'];
        const refused = facts['refused'];
        const counts = facts['accepted'] !== undefined && refused !== undefined ? `: ${facts['accepted']} accepted, ${refused} refused` : '';
        return { text: n === undefined ? `${who} sent revocation lists${counts}` : `${who} sent ${n} revocation list(s)${counts}`, tone: refused !== undefined && refused !== '0' ? 'warning' : 'info' };
      }
      case 'revocation-catchup-refused':
        return { text: `${who} sent revocation list(s) that were all refused${h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'warning' };
      case 'revocation-catchup-unavailable':
        return { text: `Our revocation list could not be sent to ${who}${facts['error'] !== undefined ? `: ${facts['error']}` : ''}`, tone: 'warning' };
      case 'revocation-hello-missing':
        return { text: `${who} is an older build: it sent no hello, so it cannot catch up on revocations`, tone: 'warning' };
      case 'requests-list':
        return { text: `${who} listed the requests of this machine (read-only, admin-signed)`, tone: 'info' };
      case 'held':
        return { text: `${who} asked to run ${call ?? 'a command'}: waiting for the owner to allow or deny it`, tone: 'info' };
      case 'hold-ended':
        return sayHoldEnded();
      case 'request-notice':
        if (facts['state'] === 'held') {
          return { text: `${who} told us a request is waiting there for its owner`, tone: 'info' };
        }
        if (facts['state'] === 'refused') {
          return { text: `${who} told us it refused a request`, tone: 'info' };
        }
        return { text: `${who} sent us a request notice`, tone: 'info' };
      case 'request-notice-end': {
        const outcome = facts['outcome'];
        const how = outcome === undefined ? undefined : NOTICE_END[outcome];
        if (outcome !== undefined && how === undefined) {
          known.value = false;
        }
        return { text: `${who} told us a request ended${outcome !== undefined ? `: ${how?.text ?? outcome}` : ''}`, tone: how?.tone ?? 'default' };
      }
      case 'request-notice-rate-limited':
        return { text: `${who} sent too many request notices (limit ${facts['limit'] ?? '?'} per minute): ${facts['dropped'] ?? 'some'} dropped`, tone: 'warning' };
      case 'request-notice-store-failed':
        return { text: `This machine cannot store the request notices of ${who}${facts['error'] !== undefined ? `: ${facts['error']}` : ''}`, tone: 'danger' };
      case 'request-denied-remotely':
        return { text: `${facts['byName'] ?? who} denied the waiting request ${call ?? ''} from a distance${facts['note'] !== undefined ? ` (${facts['note']})` : ''}`.replace(/ {2}/g, ' '), tone: 'warning' };
      case 'allow-set-requested': {
        const count = facts['count'];
        return { text: `${who} asked to allow a set of ${count === undefined ? '' : `${count} `}${plural(count, 'command', 'commands')}${facts['name'] !== undefined ? `: ${facts['name']}` : ''}`.replace(/ {2}/g, ' '), tone: 'info' };
      }
      case 'allow-set-ended': {
        const outcome = facts['outcome'];
        if (outcome === 'expired') {
          return { text: `The set of commands asked by ${who} expired without an answer`, tone: 'warning' };
        }
        if (outcome === 'withdrawn') {
          return { text: `${who} withdrew its set of commands`, tone: 'default' };
        }
        if (outcome === 'denied') {
          const by = facts['byName'] ?? (facts['by'] !== undefined ? shortOf(facts['by']) : 'its owner');
          return { text: `The set of commands asked by ${who} was denied by ${by}`, tone: 'warning' };
        }
        known.value = false;
        return { text: `The set of commands asked by ${who} ended${outcome !== undefined ? `: ${outcome}` : ''}`, tone: 'default' };
      }
      case 'allow-set-resolved': {
        const by = facts['byName'] ?? who;
        return facts['deny'] === 'true' ? { text: `${by} denied a set of commands`, tone: 'warning' } : { text: `${by} declined some commands of a set`, tone: 'default' };
      }
      case 'carry-put': {
        const to = facts['to'] !== undefined ? ` to ${shortOf(facts['to'])}` : '';
        const outcome = facts['outcome'] !== undefined ? ` (${facts['outcome']})` : '';
        return { text: `${who} handed us a ${kindWord}document to carry${to}${outcome}`, tone: 'info' };
      }
      case 'document-delivered': {
        const outcome = facts['outcome'] === undefined ? '' : `: ${facts['outcome'].replace(/-/g, ' ')}`;
        return { text: `${who} delivered a ${kindWord}document${outcome}`, tone: 'success' };
      }
      case 'document-delivery-refused': {
        const sentence = h.reason === undefined ? undefined : DELIVERY[h.reason];
        if (h.reason !== undefined && sentence === undefined) {
          known.value = false;
        }
        return { text: `A document from ${who} was refused${h.reason === undefined ? '' : `: ${sentence ?? h.reason}`}`, tone: 'warning' };
      }
      case 'document-accepted':
        return h.reason === 'already-installed' ? { text: `${docWord} of the admin was already in force: nothing changed`, tone: 'default' } : { text: `${docWord} of the admin was installed`, tone: 'success' };
      case 'document-rejected':
        return { text: `${docWord} of the admin was refused for good${h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'warning' };
      case 'document-deferred': {
        const why = h.reason === 'waiting-predecessor' ? 'it waits for the version before it' : h.reason === 'not-yet-valid' ? 'it is not valid yet' : undefined;
        if (why === undefined && h.reason !== undefined) {
          known.value = false;
        }
        return { text: `${docWord} is kept in the inbox${why !== undefined ? `: ${why}` : h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'info' };
      }
      case 'documents-unverified':
        return { text: `${facts['count'] ?? 'Some'} document(s) from the relay failed verification and were deleted`, tone: 'warning' };
      case 'notice-no-recipient':
        return { text: 'No machine is set to receive request notices: nobody is told about held or refused requests', tone: 'warning' };
      case 'notice-undelivered':
        return { text: `A request notice could not be delivered to ${recipient}${facts['cause'] !== undefined ? ` (${facts['cause']})` : ''}`, tone: 'warning' };
      case 'notice-recipient-outdated':
        return { text: `${recipient} runs an older build that does not understand request notices: update it (machine cli update)`, tone: 'warning' };
      case 'admin-key-copy-sent':
        return { text: `An encrypted copy of the admin key was sent to ${facts['to'] !== undefined ? shortOf(facts['to']) : 'a machine'}`, tone: 'info' };
      case 'admin-key-copy-received':
        return { text: `An encrypted copy of the admin key came from ${facts['from'] !== undefined ? shortOf(facts['from']) : 'a machine'} and waits for your accept or reject (machine admin key)`, tone: 'info' };
      case 'admin-key-copy-accepted':
        return { text: `An encrypted copy of the admin key was accepted and stored on this machine (${facts['tested'] === 'true' ? 'passphrase tested' : 'passphrase not tested'})`, tone: 'success' };
      case 'admin-key-copy-rejected':
        return { text: 'An encrypted copy of the admin key was rejected and removed', tone: 'default' };
      case 'audit-rotated':
        return { text: `The audit log was rotated: ${facts['entries'] ?? 'its'} entries moved to an archive`, tone: 'info' };
      case 'audit-pruned':
        return { text: `Old audit archives were deleted (${facts['entries'] ?? 'some'} entries), by machine audit prune`, tone: 'info' };
      case 'audit-migrated':
        return { text: `The audit log was split into rotating segments (${facts['entries'] ?? 'all its'} entries kept)`, tone: 'info' };
      default: {
        const limited = LIMITED[h.event];
        if (limited !== undefined) {
          return { text: `${who} sent too many ${limited} (limit ${facts['limit'] ?? '?'} per minute): the extra ones were refused for a minute`, tone: 'warning' };
        }
        known.value = false;
        return { text: `${h.event}${h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'default' };
      }
    }
  }

  function sayHoldEnded(): Said {
    const request = `The waiting request${call !== undefined ? ` ${call}` : ''}`;
    const outcome = h.holdOutcome ?? 'unknown';
    switch (outcome) {
      case 'allowed':
        return { text: `${request} was allowed by the owner`, tone: 'success' };
      case 'denied':
        return { text: `${request} was denied by the owner${h.note !== undefined ? ` (${h.note})` : ''}`, tone: 'warning' };
      case 'deadline':
        return { text: `${request} ended: nobody answered before its deadline`, tone: 'warning' };
      case 'disconnected':
        return { text: `${request} ended: the caller disconnected${facts['closedBy'] !== undefined ? ` (${facts['closedBy']})` : ''}`, tone: 'warning' };
      case 'refused':
        return { text: `${request} ended: it was refused after the wait${h.reason !== undefined ? ` (${h.reason})` : ''}`, tone: 'warning' };
      case 'revoked':
        return { text: `${request} ended: the caller was revoked while waiting`, tone: 'warning' };
      default:
        known.value = false;
        return { text: `${request} ended: ${outcome}`, tone: 'default' };
    }
  }

  const parts: string[] = [];
  if (h.reason !== undefined) {
    parts.push(`reason: ${h.reason}`);
  }
  if (h.holdOutcome !== undefined) {
    parts.push(`outcome: ${h.holdOutcome}`);
  }
  if (h.kind === 'run' && h.outcome !== undefined) {
    parts.push(`outcome: ${h.outcome}`);
  }
  for (const [key, value] of Object.entries(facts)) parts.push(`${key}: ${value}`);
  if (h.id !== undefined) {
    parts.push(`id: ${h.id}`);
  }
  const raw = `${h.event}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`;
  const title = printable(known.value ? raw : `${raw}: this version has no description for this entry, the raw name is shown`, TITLE_MAX);
  return { text: printable(said.text, 4096), title, tone: said.tone, kindTitle: HISTORY_KIND_TITLES[h.kind] };
}
