import { callDaemon, DaemonAuthError, DaemonCommandError, DaemonUnreachableError } from './daemonClient.js';
import { errorBody } from './errorBody.js';
import { checkModuleHeader } from './guard.js';
import { NetworksError, readNetworks, switchNetwork } from './networks.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// `GET /networks` and `POST /networks/switch` (MACH-197): the Networks page. The networks come from the files of the configuration folder (networks.ts), the reachability of
// each trusted machine from the daemon command `reachability` (best effort: a daemon that is down or old is a NOTE of the answer, the networks are still listed).

interface ReplyLike {
  code(status: number): ReplyLike;
  send(body: unknown): unknown;
}

interface RouteContext {
  registerRoute(method: string, subPath: string, handler: (req: unknown, reply: ReplyLike) => unknown, options?: { effect: 'read' | 'write' | 'sensitive' }): void;
}

interface ReachabilityLike {
  initialized?: unknown;
  machines?: Array<{ uuid?: unknown; name?: unknown; state?: unknown; text?: unknown; checkedAt?: unknown }>;
}

export interface ReachabilityPeer {
  uuid: string;
  name: string;
  state: string;
  text: string;
  checkedAt?: number;
}

/** What the page can say about reachability: the daemon's answer, or why there is none. */
async function reachabilityOf(configDir: string): Promise<{ known: boolean; peers: ReachabilityPeer[]; note?: string }> {
  try {
    const answer = (await callDaemon(configDir, 'reachability')) as ReachabilityLike;
    if (answer.initialized === false) {
      return { known: false, peers: [], note: 'This machine is not initialized yet: run `machine setup <relay>`, then reachability is shown here.' };
    }
    const peers: ReachabilityPeer[] = [];
    for (const m of answer.machines ?? []) {
      if (typeof m.uuid === 'string' && typeof m.state === 'string' && typeof m.text === 'string') {
        peers.push({ uuid: m.uuid, name: typeof m.name === 'string' ? m.name : m.uuid, state: m.state, text: m.text, ...(typeof m.checkedAt === 'number' ? { checkedAt: m.checkedAt } : {}) });
      }
    }
    return { known: true, peers };
  } catch (err) {
    if (err instanceof DaemonUnreachableError || err instanceof DaemonAuthError) {
      return { known: false, peers: [], note: `Reachability is not shown: ${getErrorMessage(err)}` };
    }
    if (err instanceof DaemonCommandError && /Unknown command/.test(getErrorMessage(err))) {
      return { known: false, peers: [], note: 'The daemon is older than this module and cannot tell which machines are reachable: update it with `machine cli update` and restart it.' };
    }
    return { known: false, peers: [], note: `Reachability is not shown: ${getErrorMessage(err)}` };
  }
}

function failureOf(err: unknown): { status: number; body: ReturnType<typeof errorBody> } {
  if (err instanceof NetworksError) {
    return { status: err.status, body: errorBody(err.status, err.kind, getErrorMessage(err)) };
  }
  const message = getErrorMessage(err);
  return { status: 500, body: errorBody(500, 'internal', message) };
}

export function registerNetworksRoutes(ctx: RouteContext, configDir: () => string, now: () => number = () => Math.floor(Date.now() / 1000)): void {
  ctx.registerRoute('GET', '/networks', async (_req, reply) => {
    try {
      const dir = configDir();
      const read = readNetworks(dir);
      const reachability = await reachabilityOf(dir);
      const nameOf = new Map(reachability.peers.map((p) => [p.uuid, p.name]));
      return reply.code(200).send({
        active: read.active,
        networks: read.networks.map((n) => ({ ...n, peers: n.peers.map((p) => ({ ...p, name: nameOf.get(p.uuid) ?? p.uuid })) })),
        reachability,
        // The two things the page cannot do itself, with their exact commands (the module only views and switches).
        commands: { copy: 'machine network copy <from> <to>', pin: 'machine peer connect <machine> --network <name> --address <host:port>' },
        now: now(),
      });
    } catch (err) {
      const failure = failureOf(err);
      return reply.code(failure.status).send(failure.body);
    }
  });

  // `write`, not `sensitive`: it changes one local parameter that `machine network use` changes too (nothing signed, no secret, reversible by switching back).
  ctx.registerRoute(
    'POST',
    '/networks/switch',
    (req, reply) => {
      const refusal = checkModuleHeader(req);
      if (refusal !== undefined) {
        return reply.code(refusal.status).send(errorBody(refusal.status, 'forbidden', refusal.error));
      }
      try {
        const body = (typeof req === 'object' && req !== null ? (req as { body?: unknown }).body : undefined) as { network?: unknown; from?: unknown } | undefined;
        if (typeof body?.network !== 'string' || typeof body.from !== 'string') {
          return reply.code(400).send(errorBody(400, 'bad_request', 'the body must be { "network": "<name>", "from": "<the active network the page shows>" }: reload the page and try again'));
        }
        const result = switchNetwork(configDir(), body.network, body.from);
        return reply.code(200).send({ ok: true, ...result, switchedAt: now() });
      } catch (err) {
        const failure = failureOf(err);
        return reply.code(failure.status).send(failure.body);
      }
    },
    { effect: 'write' },
  );
}
