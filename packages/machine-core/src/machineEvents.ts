// The events machine publishes to the queue about ITS OWN changes (MACH-289). No I/O: this file holds the event shapes, the port the daemon
// calls AFTER a change is saved, and the catalog declared to the queue (`registerEvents`). The adapter that talks to `@wadeck-app/queue-sdk`
// lives in machine-cli. An event is information only: it grants nothing, and no command depends on it (a queue failure never fails a command).

/** The queue source the events are declared under (`[a-z0-9][a-z0-9_-]*`). */
export const MACHINE_QUEUE_SOURCE = 'machine';

/** Why an allow event concerns the whole policy rather than one list: `peer` is then this. */
export const WHOLE_POLICY = 'whole-policy';

export interface PolicyChangeFields {
  /** UUID of the machine that applied the change. */
  machine: string;
  /** The list the entries concern: `defaults` or a peer uuid; for `machine.policy.changed` the whole policy. */
  peer: string;
  /** The id of the signed document (an op id, or the policy id). */
  id: string;
  /** What was decided: `allow`, `unblock`, `deny`, `revoke` (ops) or `installed` (policy). */
  decision: string;
  /** The policy version for a whole policy; null for an op (ops carry no version). */
  version: number | null;
  /** ISO 8601 time the change was applied here. */
  at: string;
}

export interface RequestDecidedFields {
  machine: string;
  /** UUID of the peer that asked. */
  peer: string;
  /** The request id (or the set id of a batch request). */
  id: string;
  /** `allowed`, `denied`, `deadline`, `disconnected`, `refused`, `revoked` for a held request; `granted`, `partial`, `denied` for a set. */
  decision: string;
  version: number | null;
  at: string;
}

export interface InboxReceivedFields {
  /** The topic of the app message; its body is never part of an event. */
  topic: string;
  /** The message id. */
  id: string;
  /** UUID of the authenticated sender. */
  from: string;
  at: string;
}

export type MachineEvent =
  | { name: 'machine.allow.signed'; payload: PolicyChangeFields }
  | { name: 'machine.allow.revoked'; payload: PolicyChangeFields }
  | { name: 'machine.policy.changed'; payload: PolicyChangeFields }
  | { name: 'machine.request.decided'; payload: RequestDecidedFields }
  | { name: 'machine.inbox.received'; payload: InboxReceivedFields };

export type MachineEventName = MachineEvent['name'];

/**
 * The port. `emit` is called after the change is saved, never before; it must not throw and must not block the caller (the adapter delivers in
 * the background and reports a failure itself). Absent sink in a caller: nothing is published.
 */
export interface MachineEventSink {
  emit(event: MachineEvent): void;
}

/** Typed so that adding an event to the union breaks the build until it is listed here (and declared below). */
export const MACHINE_EVENT_NAMES: Record<MachineEventName, true> = {
  'machine.allow.signed': true,
  'machine.allow.revoked': true,
  'machine.policy.changed': true,
  'machine.request.decided': true,
  'machine.inbox.received': true,
};

/** One declared event, in the shape `queue-sdk` `registerEvents` sends. */
export interface MachineEventDeclaration {
  name: MachineEventName;
  description: string;
  schema: Record<string, unknown>;
  example: Record<string, unknown>;
  correlationKey: string;
}

const str = (description: string): Record<string, unknown> => ({ type: 'string', description });
const versionSchema = { type: ['integer', 'null'], description: 'Policy version; null when the event is about an op or a request.' };

const policySchema = (peerText: string, decisionText: string): Record<string, unknown> => ({
  type: 'object',
  properties: {
    machine: str('UUID of the machine that applied the change.'),
    peer: str(peerText),
    id: str('Id of the signed document (op id, or policy id).'),
    decision: str(decisionText),
    version: versionSchema,
    at: str('ISO 8601 time the change was applied on this machine.'),
  },
  required: ['machine', 'peer', 'id', 'decision', 'version', 'at'],
  additionalProperties: false,
});

const MACHINE_UUID = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER_UUID = '9c5b94b1-35aa-4f0b-8f6a-0123456789cd';

export const machineEventDeclarations: readonly MachineEventDeclaration[] = [
  {
    name: 'machine.allow.signed',
    description:
      'A signed op that WIDENS rights was applied on this machine (an allow, or the unblock of a command). Fires once per op and list, on the machine that applies it, after it is saved; an op already applied (replay) does not fire it. Does NOT fire for a whole policy (machine.policy.changed) nor for a restriction (machine.allow.revoked).',
    schema: policySchema('The list the entries concern: "defaults", a peer uuid, or "deny" (the machine-wide deny list).', 'allow (an entry was allowed) or unblock (a deny entry was removed).'),
    example: { machine: MACHINE_UUID, peer: 'defaults', id: 'q8Zr3kV0b1xYw2Lc9aT4Pg', decision: 'allow', version: null, at: '2026-12-26T10:00:00.000Z' },
    correlationKey: 'payload.id',
  },
  {
    name: 'machine.allow.revoked',
    description:
      'A signed op that RESTRICTS rights was applied on this machine (an entry removed from an allow list, or a command denied). Fires once per op and list, on the machine that applies it, after it is saved; a replay does not fire it. Does NOT fire for a whole policy (machine.policy.changed) nor for a widening (machine.allow.signed).',
    schema: policySchema('The list the entries concern: "defaults", a peer uuid, or "deny" (the machine-wide deny list).', 'revoke (an entry was removed from an allow list) or deny (a command was denied).'),
    example: { machine: MACHINE_UUID, peer: PEER_UUID, id: 'Zt0aV4mQ7bNn1cXk2YdLpA', decision: 'revoke', version: null, at: '2026-12-26T10:00:00.000Z' },
    correlationKey: 'payload.id',
  },
  {
    name: 'machine.policy.changed',
    description:
      'A whole signed policy was installed on this machine (a new version). Fires once per installed version, after it is saved; the same policy again (replay) does not fire it. Does NOT fire for the ops that add or remove single entries (machine.allow.signed, machine.allow.revoked).',
    schema: policySchema('Always "whole-policy".', 'Always "installed".'),
    example: { machine: MACHINE_UUID, peer: WHOLE_POLICY, id: '7f1c2d3e-4a5b-4c6d-8e9f-0123456789ef', decision: 'installed', version: 12, at: '2026-12-26T10:00:00.000Z' },
    correlationKey: 'payload.id',
  },
  {
    name: 'machine.request.decided',
    description:
      'A request this machine held for its owner ended, or an allow set another machine asked for was decided. Fires once per request or set, on the machine that held it, after the decision is recorded. For a held request the decision is allowed, denied, deadline, disconnected, refused or revoked; for a set it is granted, partial or denied. Does NOT fire when a request is refused at once without being held.',
    schema: {
      type: 'object',
      properties: {
        machine: str('UUID of the machine that decided.'),
        peer: str('UUID of the peer that asked.'),
        id: str('The request id, or the set id of a batch request.'),
        decision: str('allowed, denied, deadline, disconnected, refused, revoked (held request); granted, partial, denied (set).'),
        version: versionSchema,
        at: str('ISO 8601 time of the decision on this machine.'),
      },
      required: ['machine', 'peer', 'id', 'decision', 'version', 'at'],
      additionalProperties: false,
    },
    example: { machine: MACHINE_UUID, peer: PEER_UUID, id: '3d9e7a10-6b2f-4e58-9c41-0123456789aa', decision: 'allowed', version: null, at: '2026-12-26T10:00:00.000Z' },
    correlationKey: 'payload.id',
  },
  {
    name: 'machine.inbox.received',
    description:
      'An app message was stored in the local inbox of this machine (machine inbox). Fires once per message id, after it is stored; a message received again (same id) does not fire it, and a full inbox (message not stored) does not either. The body of the message is never in the event: read it with machine inbox --topic <topic>.',
    schema: {
      type: 'object',
      properties: {
        topic: str('Topic of the message.'),
        id: str('Message id.'),
        from: str('UUID of the authenticated sender.'),
        at: str('ISO 8601 time the message was stored.'),
      },
      required: ['topic', 'id', 'from', 'at'],
      additionalProperties: false,
    },
    example: { topic: 'task', id: `${MACHINE_UUID}:aaaaaaaaaaaaaaaaaaaaaa`, from: PEER_UUID, at: '2026-12-26T10:00:00.000Z' },
    correlationKey: 'payload.id',
  },
];

/** The ISO time of an epoch-seconds clock. */
export const isoAt = (epochSeconds: number): string => new Date(epochSeconds * 1000).toISOString();

export interface ChangeContext {
  machine: string;
  /** The id of the signed document. */
  id: string;
  /** Epoch seconds the change was applied here. */
  at: number;
}

type PolicyChangeEvent = Extract<MachineEvent, { payload: PolicyChangeFields }>;

/** An allow or the unblock of a deny entry widens (`machine.allow.signed`); everything else restricts (`machine.allow.revoked`). */
function decisionOf(item: { list: string; action: string }): { name: PolicyChangeEvent['name']; decision: string } {
  const deny = item.list === 'deny';
  if (item.action === 'put') {
    return deny ? { name: 'machine.allow.revoked', decision: 'deny' } : { name: 'machine.allow.signed', decision: 'allow' };
  }
  return deny ? { name: 'machine.allow.signed', decision: 'unblock' } : { name: 'machine.allow.revoked', decision: 'revoke' };
}

/**
 * The events of ONE admitted op: one per (list, decision), whatever the number of entries (never one per entry: an allow set is hundreds). `took`
 * names the items that really changed something (a write that lost to a later one did not); absent: all of them. The command text is never in an event.
 */
export function policyOpEvents(ctx: ChangeContext, items: readonly { list: string; action: string }[], took?: ReadonlySet<number>): PolicyChangeEvent[] {
  const seen = new Set<string>();
  const events: PolicyChangeEvent[] = [];
  items.forEach((item, index) => {
    if (took !== undefined && !took.has(index)) {
      return;
    }
    const { name, decision } = decisionOf(item);
    const key = `${name}|${item.list}|${decision}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    events.push({ name, payload: { machine: ctx.machine, peer: item.list, id: ctx.id, decision, version: null, at: isoAt(ctx.at) } });
  });
  return events;
}

/** The event of a whole policy that was installed. */
export function policyChangedEvent(ctx: ChangeContext, version: number): PolicyChangeEvent {
  return { name: 'machine.policy.changed', payload: { machine: ctx.machine, peer: WHOLE_POLICY, id: ctx.id, decision: 'installed', version, at: isoAt(ctx.at) } };
}
