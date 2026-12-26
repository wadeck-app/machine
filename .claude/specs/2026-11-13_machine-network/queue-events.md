# Queue events (MACH-289)

machine publishes its own events to the queue through `@wadeck-app/queue-sdk`, like task, flow and orchestrator (`MAP-EVENTS-PUBLISH`). Source `machine`.

## Rules

- Port `MachineEventSink` (machine-core, no I/O); adapter `packages/machine-cli/src/queueEventSink.ts`; the daemon is the only wiring point (`daemonEntry.ts`).
- Called AFTER the change is saved, only for a change that happened on this node (a replay or a refusal fires nothing).
- A queue failure never fails the command: one `[warn]` line in the daemon log with the cause. No automatic replay.
- The catalog (`machineEventDeclarations`, machine-core) is declared at every daemon start (`registerEvents`). Tests tie catalog and code: every payload a call site produces is checked against the declared schema (`machineEventsCheck.testUtil.ts`).
- Payloads carry ids, names and times only: never a command text, a message body or a secret.
- Tests: `QUEUE_SDK_OFF=1` through `vitest.setup.ts`; the adapter test unsets it and uses `startFakeQueueDaemon()`.

## Events

| Event | Fires on | Call site |
|---|---|---|
| `machine.allow.signed` | an admin op that widens (allow, unblock) is applied | `documentApply.ts` (`admit`, `admitWrites`) |
| `machine.allow.revoked` | an admin op that restricts (remove, deny) is applied | same |
| `machine.policy.changed` | a whole policy is installed (payload `version`) | `documentApply.ts` (`install`) |
| `machine.request.decided` | a held request ends (allowed, denied, deadline, disconnected, refused, revoked); an allow set leaves `open` through a resolve | `peerService.ts` (`announce` of `hold`, set resolve) |
| `machine.inbox.received` | an app message is stored in the local inbox `{topic, id, from, at}` | `appMessageHandlers.ts` (`taskInboxHandler`) |

Op events are one per (list, decision), not per entry; `peer` is the list (`defaults`, a peer uuid, or `deny`), `id` the op id, `version` null.

## Not covered

- Policy changes made locally (policy mode `local`, `machine policy ...`): they do not go through the document applier.
- A set that becomes `granted`/`partial` because the policy now covers it: the state is derived when read, not decided at a moment.
- Subscribers are looked up by the queue from the daemon working directory (SDK default `cwd`): machine has no project folder. Open point.
