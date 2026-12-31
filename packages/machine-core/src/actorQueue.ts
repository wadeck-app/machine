import type { ActorDeliveryLine, ActorLine, ActorResult } from './actorProtocol.js';
import type { Attachment } from './attachments.js';

export type { ActorDeliveryLine, ActorLine, ActorResult } from './actorProtocol.js';

// The queue of ONE actor on one machine (actor-delivery plan). Pure: no I/O, no clock, no timer. The state is plain JSON and every reduction returns a new one.
// The daemon MUST persist the state returned with `deliver` BEFORE it writes the line to the child, and send `interrupted`/`restart` after loading a state.

/** A message of the queue: an allowed command of the log with a non-null actor. */
export interface ActorMessage {
  /** The proposalId. */
  id: string;
  /** The log slot: increasing in apply order, it is what makes a replayed enqueue harmless. */
  index: number;
  command: string;
  stdin?: string;
  at: number;
  author: string;
  catchup: boolean;
  /** Files of the message (attachments.md). */
  attachments?: Attachment[];
}

export type ActorBlockCode = 'failed' | 'attempts-exhausted' | 'actor-undefined' | 'not-allowed' | 'attachments';

/** Whether the head may be delivered now: decided by the caller from the actor definitions, the policy and the files present. */
export type ActorDeliverGate =
  { ok: true; attachments?: NonNullable<ActorDeliveryLine['attachments']> } | { ok: false; code: 'actor-undefined' | 'not-allowed' | 'attachments'; reason: string };

export interface ActorHead {
  phase: 'queued' | 'delivering' | 'unavailable' | 'blocked';
  /** Deliveries made, sent to the actor as `attempt`. */
  attempts: number;
  /** Deliveries that ended without `done` (exit, deadline, restart) since the last retry: what `maxAttempts` bounds. */
  interrupted: number;
  /** An earlier delivery may have had an effect: the next one is flagged. */
  redelivery: boolean;
  claimed?: boolean;
  unavailableReason?: string;
  block?: { code: ActorBlockCode; reason: string };
}

export interface ActorQueueState {
  v: 1;
  actor: string;
  /** Highest slot ever enqueued. */
  lastIndex: number;
  /** items[0] is the head, described by `head`. */
  items: ActorMessage[];
  head: ActorHead;
}

export interface ActorQueueSettings {
  /** Deliveries of one message that may end without `done` before the queue blocks. Integer >= 1. */
  maxAttempts: number;
}

export type ActorQueueEvent =
  | { kind: 'enqueue'; message: ActorMessage }
  /** Deliver the head if it can be. `wake`: something happened outside (not a timer), so an `unavailable` head is tried again. */
  | { kind: 'deliver'; gate: ActorDeliverGate; wake: boolean }
  | { kind: 'line'; line: ActorLine }
  | { kind: 'interrupted'; cause: 'exit' | 'deadline' | 'restart' }
  | { kind: 'retry'; id: string }
  | { kind: 'skip'; id: string }
  /** No machine holds a file of the head any more (attachments.md section 5): a no-op unless `id` is the head and not in delivery. */
  | { kind: 'lost'; id: string; reason: string };

export interface ActorQueueStep {
  state: ActorQueueState;
  /** The line to write to the child. */
  deliver?: ActorDeliveryLine;
  /** The head that left the queue. */
  removed?: { id: string; result: Exclude<ActorResult, 'failed' | 'unavailable'> | 'skipped' | 'lost'; reason?: string; /** lost only: what the fix asks to send again. */ command?: string };
}

const MAX_REASON_CHARS = 500;
const bounded = (reason: string): string => (reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS - 3)}...` : reason);

const freshHead = (): ActorHead => ({ phase: 'queued', attempts: 0, interrupted: 0, redelivery: false });

export const emptyActorQueue = (actor: string): ActorQueueState => ({ v: 1, actor, lastIndex: 0, items: [], head: freshHead() });

/** The head without what only describes its current phase. */
const counters = ({ attempts, interrupted, redelivery }: ActorHead): ActorHead => ({ phase: 'queued', attempts, interrupted, redelivery });

const shift = (state: ActorQueueState): ActorQueueState => ({ ...state, items: state.items.slice(1), head: freshHead() });

const blocked = (head: ActorHead, code: ActorBlockCode, reason: string): ActorHead => ({ ...counters(head), phase: 'blocked', block: { code, reason: bounded(reason) } });

const isGateBlock = (head: ActorHead): boolean => head.block?.code === 'actor-undefined' || head.block?.code === 'not-allowed' || head.block?.code === 'attachments';

function deliverHead(state: ActorQueueState, gate: ActorDeliverGate, wake: boolean): ActorQueueStep {
  const { head } = state;
  const message = state.items[0];
  const deliverable = head.phase === 'queued' || (head.phase === 'unavailable' && wake) || (head.phase === 'blocked' && isGateBlock(head));
  if (message === undefined || !deliverable) {
    return { state };
  }
  if (!gate.ok) {
    return { state: { ...state, head: blocked(head, gate.code, gate.reason) } };
  }
  const attempt = head.attempts + 1;
  const { id, index, command, stdin, at, author, catchup } = message;
  const attachments = message.attachments?.length ? gate.attachments : undefined;
  if (message.attachments?.length && attachments?.length !== message.attachments.length) {
    throw new Error(`actor "${state.actor}": message ${id} has ${message.attachments.length} attachment(s) with no local path, and a message never goes without its files. Fix: this is a bug of machine, report it`);
  }
  return {
    state: { ...state, head: { ...counters(head), phase: 'delivering', attempts: attempt } },
    deliver: { v: 1, id, index, actor: state.actor, command, ...(stdin !== undefined ? { stdin } : {}), at, author, attempt, redelivery: head.redelivery, catchup, ...(attachments ? { attachments } : {}) },
  };
}

function actorLine(state: ActorQueueState, line: ActorLine): ActorQueueStep {
  const { head } = state;
  const id = state.items[0]?.id;
  if (head.phase !== 'delivering' || line.id !== id) {
    throw new Error(`actor "${state.actor}" wrote "${line.kind}" for ${line.id}, which is not the message in delivery (${head.phase === 'delivering' ? id : 'none'}). Fix: the actor answers only the id of the line it just received`);
  }
  if (line.kind === 'claim') {
    return { state: { ...state, head: { ...head, claimed: true } } };
  }
  const { result, reason } = line;
  switch (result) {
    case 'failed':
      return { state: { ...state, head: { ...blocked(head, 'failed', reason ?? 'the actor gave no reason'), redelivery: true } } };
    case 'unavailable':
      return { state: { ...state, head: { ...counters(head), phase: 'unavailable', ...(reason !== undefined ? { unavailableReason: bounded(reason) } : {}) } } };
    case 'applied':
    case 'refused':
    case 'ignored':
      return { state: shift(state), removed: { id: line.id, result, ...(reason !== undefined ? { reason: bounded(reason) } : {}) } };
  }
}

function interrupted(state: ActorQueueState, cause: string, maxAttempts: number): ActorQueueStep {
  // a child that exits while nothing is in flight is normal
  if (state.head.phase !== 'delivering') {
    return { state };
  }
  const head: ActorHead = { ...counters(state.head), interrupted: state.head.interrupted + 1, redelivery: true };
  if (head.interrupted < maxAttempts) {
    return { state: { ...state, head } };
  }
  const reason = `${head.interrupted} deliveries ended without "done" (bound ${maxAttempts}, last: ${cause}). Fix: read the log of actor "${state.actor}", repair it, then retry or skip`;
  return { state: { ...state, head: blocked(head, 'attempts-exhausted', reason) } };
}

/** The head `retry`/`skip` act on; the id is required so that a command typed late never hits the next message. */
function operatorHead(state: ActorQueueState, kind: 'retry' | 'skip', id: string): ActorHead {
  const current = state.items[0]?.id;
  const refuse = (cause: string): never => {
    throw new Error(`cannot ${kind} ${id} of actor "${state.actor}": ${cause}`);
  };
  if (current === undefined) {
    return refuse('the queue is empty. Fix: read the queue status');
  }
  if (current !== id) {
    return refuse(`the head is ${current}. Fix: ${kind} that id, or read the queue status`);
  }
  const { head } = state;
  if (head.phase === 'delivering') {
    return refuse('it is in delivery. Fix: wait for its result or the deadline');
  }
  if (head.phase === 'queued') {
    return refuse('it is not blocked, it is waiting for its delivery. Fix: nothing to do');
  }
  if (kind === 'retry' && head.phase === 'unavailable') {
    return refuse('the actor is unavailable, it is delivered again on the next event. Fix: make the actor available, or skip');
  }
  if (kind === 'retry' && isGateBlock(head)) {
    return refuse(`it is delivered by itself once this is solved: ${head.block?.reason}`);
  }
  return head;
}

export function reduceActorQueue(state: ActorQueueState, event: ActorQueueEvent, settings: ActorQueueSettings): ActorQueueStep {
  if (!Number.isInteger(settings.maxAttempts) || settings.maxAttempts < 1) {
    throw new Error(`actor "${state.actor}": maxAttempts is ${settings.maxAttempts}. Fix: set it to an integer of 1 or more in the actor settings`);
  }
  switch (event.kind) {
    case 'enqueue':
      if (event.message.index <= state.lastIndex) {
        return { state };
      }
      return { state: { ...state, lastIndex: event.message.index, items: [...state.items, event.message] } };
    case 'deliver':
      return deliverHead(state, event.gate, event.wake);
    case 'line':
      return actorLine(state, event.line);
    case 'interrupted':
      return interrupted(state, event.cause, settings.maxAttempts);
    case 'retry': {
      const head = operatorHead(state, 'retry', event.id);
      return { state: { ...state, head: { ...counters(head), interrupted: 0 } } };
    }
    case 'skip':
      operatorHead(state, 'skip', event.id);
      return { state: shift(state), removed: { id: event.id, result: 'skipped' } };
    case 'lost':
      if (state.items[0]?.id !== event.id || state.head.phase === 'delivering') {
        return { state };
      }
      return { state: shift(state), removed: { id: event.id, result: 'lost', reason: bounded(event.reason), command: state.items[0].command } };
  }
}
