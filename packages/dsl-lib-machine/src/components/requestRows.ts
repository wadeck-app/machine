import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import type { CallerAsk } from '../lib/callerAsk.js';
import type { AllowSet } from '../lib/allowSetFlow.js';

// The rows of the Requests page as the module backend answers them (and as the other machines report them): the one table draws them. Moved here from the components of the
// layout A (cards per machine), deleted when the user kept only layout B; the shape did not change.

/** A request held right now (a caller waits). */
export interface HeldRequestRow {
  /** What the Deny button posts: the id of the held request. */
  id: string;
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  /** What the command runs when it uses a command alias (command-aliases.md): shown under it, the alias form stays the one an Allow signs. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias (alias not defined in the policy in force, no policy known): the Command cell shows it as a muted note. */
  expansionNote?: string;
  /** Seconds until the hold ends, by the clock of the daemon, at the time the page was fetched. */
  secondsLeft: number;
  askedText: string;
  /** Seconds between the ask and the moment the page got the row (when the backend knows it): the page makes "asked X ago" tick from it, like the countdown. Absent: `askedText` is shown as is. */
  askedSecondsAgo?: number;
  /** What the Allow dialog shows next to the peer. */
  countText: string;
  /** The `machine admin allow ...` command that does the same from a terminal. */
  nextCommand: string;
  nextWhere: string;
  /** Held on ANOTHER machine (the admin machine listed it): the machine Allow signs for. Absent: this machine (`allow.machine`). */
  machine?: { uuid: string; name: string };
  /** The machine that holds the request when it is THIS one (shown as "to <machine>"; `machine` is set only for another machine, it also routes Allow and Deny). */
  targetName?: string;
  /** Whether Allow is offered for the machine of this row. Default: `allow.available`. */
  canAllow?: boolean;
  /** Why Allow is not offered for the machine of this row (the tooltip of the disabled icon). Default: the note of `allow`. */
  allowOffNote?: string;
  /** Epoch milliseconds at which `secondsLeft` was read: the countdown runs from it. Default: when the list arrived. */
  fetchedAtMs?: number;
  /** Present: this row is a NOTICE another machine reported (not verified live); the text says by whom and when. Shown muted, the row has no "asked" text. */
  note?: string;
  /** The one-line form of `note` for a table cell. */
  noteShort?: string;
  /** A notice row only: epoch seconds at which the other machine reported it (the unified table sorts on it; the ask time itself is not known). */
  reportedAt?: number;
  /** The notice carries only the first part of the command. */
  commandTruncated?: boolean;
  /** The request waits for the renewal of an exhausted or expired entry (hold-for-approval.md, "Renewal"): the Allow replaces that entry. */
  renewal?: WaitingRenewal;
  /** What the entry replaced by the renewal stands for (read time, same table): shown in the details with the entry. */
  renewalExpanded?: string;
  /** What the CALLER asked the owner for (`machine run --times/--for/--why`, decision 96): its wish, untrusted text, only pre-fills the Allow. */
  ask?: CallerAsk;
  /** The rule the CALLER declared for the stdin of the held request (stdin-input.md): the Allow writes it into the entry, otherwise the held run ends `input-not-allowed`. */
  inputDecl?: InputDeclaration;
  /** MACH-329: a SAMPLE actor and stdin payload, served by a data scenario only (no real request has them). The row is marked sample and signs nothing. */
  actorSample?: { actor: string; payload?: string };
}

/** A request refused because its command is not allowed (nobody waits). */
export type PendingRequestRow = {
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  /** What the command runs when it uses a command alias (command-aliases.md): shown under it, the alias form stays the one an Allow signs. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias (alias not defined in the policy in force, no policy known): the Command cell shows it as a muted note. */
  expansionNote?: string;
  countText: string;
  firstSeenText: string;
  lastSeenText: string;
  /** Epoch seconds of the last refusal (this page's clock): what the unified table sorts on and what a hidden request is compared with. Absent: an older module backend, or a notice that gave none. */
  lastSeenAt?: number;
  /** The last refusal is older than the days this machine keeps (decision 212): not counted, hidden until asked. */
  old?: true;
  /** The `machine admin allow ...` command that does the same from a terminal. */
  nextCommand: string;
  nextWhere: string;
  /** Whether Allow is offered for this row. Default: `allow.available`. */
  canAllow?: boolean;
  /** Present: this row is a NOTICE another machine reported (not verified live); the text says by whom and when. */
  note?: string;
  /** The one-line form of `note` (a table cell is narrow): shown in the cell, the full `note` is the text of the info tip next to it. */
  noteShort?: string;
  /** The notice carries only the first part of the command. */
  commandTruncated?: boolean;
  /** A notice row only (decision 100): what Dismiss names, the machine that reported it and the request id. Present: the row has a Dismiss button. */
  notice?: { machine: string; id: string };
  /** The request waits for the renewal of an exhausted or expired entry: the Allow replaces that entry. */
  renewal?: WaitingRenewal;
  /** What the entry replaced by the renewal stands for (read time, same table): shown in the details with the entry. */
  renewalExpanded?: string;
  /** What the caller asked the owner for (a held request only): pre-fills the lifetime of the Allow, never applied by itself. */
  ask?: CallerAsk;
  /** The rule the CALLER declared for the stdin of the held request (stdin-input.md): the Allow writes it into the entry, otherwise the held run ends `input-not-allowed`. */
  inputDecl?: InputDeclaration;
};

/** A set of commands with where it comes from: what the card needs to sign for it and to resolve it. */
export interface AllowSetItem {
  set: AllowSet;
  /** `self`, or the uuid of the machine that holds it. */
  machineRef: string;
  /** Whether Allow is offered for that machine. */
  canAllow: boolean;
  /** Why not, and what to run instead (empty when it is). */
  allowNote: string;
  /** True when no admin command exists for this set (policy mode local, MACH-161): the card prints no command, `allowNote` says what to do instead. */
  noAdminCommand?: boolean;
  /** Epoch milliseconds at which `secondsLeft` was read. */
  fetchedAtMs: number;
}
