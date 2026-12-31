# @wadeck-app/machine-distribute-client

Run a command on every machine of your machine network from Node and `await` it. The call resolves when every machine that was awake at submission has finished; it never polls and has no delay to set. Node >= 24, ESM and CommonJS.

## Install

In the consuming project's `.npmrc`: `@wadeck-app:registry=https://npm.pkg.github.com` (plus your GitHub Packages token in your user config).

```sh
npm install @wadeck-app/machine-distribute-client@latest
```

Published by `publish.yml` on each push to `main`, with the same CalVer version as `machine-cli`.

## Use

```ts
import { distribute } from '@wadeck-app/machine-distribute-client';

const result = await distribute('<@queue> push build.done', { stdin: '{"ok":true}' });
// { id, index, complete, machines: [{ machine: 'alpha', state: 'applied', code: 'ok', ... }, ...] }
```

It talks to the daemon of this machine (loopback HTTP, token of `<configDir>/health_token`), so the `machine` daemon must be running here. It adds no network listener and sends nothing to the relay.

## Messages to actors

```ts
const sent = await distribute('task create', { actor: 'task', stdin: '{"title":"x"}' });
// sent.id is the `id` of the delivery line the actor receives
```

Files go with a message as `attachments` ([reference](docs/reference.md#attachments)):

```ts
await distribute('task create', { actor: 'task', stdin: '{"title":"x"}', attachments: [{ path: './shot.png' }] });
```

A target that does not allow the message yet causes no rejection: `warnings` (second argument of `onSubmitted`, and `result.warnings`) names the fix, and the message waits in its queue there.

A daemon without actors gets nothing: `DaemonTooOldError`. States and `actorQueues()`: [reference](docs/reference.md#actor-messages).

## What you get

| Call | Result |
|---|---|
| `distribute(command, { stdin, actor, attachments, signal, onProgress, onSubmitted, configDir })` | `DistributeResult`, once every awake machine has finished or the daemon ceiling is reached; sleeping machines are `pending-delivered-on-wake` and never block |
| `result(id, { configDir })` | the same result for an id, final or in progress; does not wait |
| `actorQueues({ configDir })` | the actor queues of this machine; does not wait |

A machine that refused, failed or did not answer is data in `machines[]`, not a rejection. The call rejects only when the command was not submitted or the wait itself broke; every rejection is a `MachineDistributeError` with `code`, `message`, `fix` and, once submitted, `id`.

`unreachable` means "unknown", not "not applied": read `result(id)` later.

## Documentation

- [Reference](docs/reference.md): options, result, errors, reconnect, abort, versioning.
- [Troubleshooting](docs/troubleshooting.md): every error, its cause and the fix.
- [Protocol](https://github.com/wadeck-app/machine/blob/main/docs/distribute-protocol.md) and [contract file](contract/distribute-protocol-1.json): the wire, for clients in other languages.
