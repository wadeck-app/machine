import type { DeliveryMachineWire, DistributeAnswer, ErrorBody, RouteAnswer } from './routeContracts.js';

// `POST /delivery-retry` on mock data (the dev-only scenarios): what the daemon (machine-cli `deliveryRetry.ts`) and the module backend (`deliveryRetry.ts`) answer, shared by
// the Candidacies and the Machines mocks. The daemon keeps the documents of a run that did not store them all, in memory, and the first retry delivers them: the mock does
// the same, from the delivery the scenario planned. BROWSER-SAFE: no import of another package, no Node API.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The codes of a machine that ANSWERED with a refusal: the daemon keeps its documents for the retry (machine-cli `deliveryRetry.ts`, `REFUSAL_CODES`). */
export const REFUSAL_CODES: ReadonlySet<string> = new Set(['refused', 'peer-too-old', 'unexpected-answer']);

/** What the daemon says for a machine that cannot be reached when no relay keeps the documents (machine-cli `deliveryMachines.ts`): the same words. */
export const OFFLINE_REASON = 'signed and recorded here, not delivered yet';
export const offlineNext = (name: string, retry: string): string => `${name} cannot be reached. It gets the documents when you press Retry delivery, or run \`${retry}\`, while it is online`;

/** The warning line of the CLI for machines that could not be told (machine-cli `distribute.ts`, `offlineLines`): hand-written for the mock. */
export function offlineReport(machines: Array<{ name: string; kind: string }>, what: string, retry: string): { err: string } {
  const names = machines.map((m) => `${m.name} (${m.kind})`).join(', ');
  const causes = machines.map((m) => `${m.name}: connect ETIMEDOUT`).join('; ');
  return { err: `[warn] offline, not told yet: ${names}. No relay inbox is available (no relay is configured, or this machine has no admin relay token: \`machine admin login\`) and they could not be reached directly, so ${what} stands and every online machine has it, but these do not know it yet. When they are online, run \`${retry}\` from this machine to send what is missing (safe to run again). Cause: ${causes}\n` };
}

/** Same text as the module backend (`RETRY_RULE`). */
export const RETRY_RULE = 'expected exactly {"uuid": "<uuid of the machine the approval or the revocation was about>"}, nothing else: reload the page and try again';

const refuse = (status: number, kind: string, error: string): RouteAnswer<never> => ({ status, body: { status, kind, error, message: error } as ErrorBody });

/** The uuid of the body when it is exactly `{ uuid }`, else the 400 answer of the backend. */
export function retryUuid(body: unknown): { uuid: string } | RouteAnswer<never> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refuse(400, 'bad_request', RETRY_RULE);
  }
  const keys = Object.keys(body);
  const uuid = (body as { uuid?: unknown }).uuid;
  if (keys.length !== 1 || typeof uuid !== 'string' || !UUID.test(uuid)) {
    return refuse(400, 'bad_request', RETRY_RULE);
  }
  return { uuid };
}

/** The refusal of the daemon when it keeps nothing (409, reason `nothing-retained`): the same words. */
export const nothingRetained = (uuid: string): RouteAnswer<never> =>
  refuse(
    409,
    'nothing-retained',
    `this machine keeps no documents to send again for ${uuid}: the daemon keeps them only in memory, they are lost when the daemon restarts and after a run that delivered everything. Run \`machine admin resend ${uuid}\` in a terminal (it asks the admin passphrase)`,
  );

/**
 * The answer of the first retry: every machine that failed is now in the relay inbox (the machines that were not failed keep their entry), so nothing failed any more.
 * `exclude` is the revoked machine of a revocation: it has no entry once it is removed from the relay.
 */
export function retriedAnswer(planned: { subject: { uuid: string; name: string }; machines: DeliveryMachineWire[]; retry: string }, exclude?: string): DistributeAnswer {
  const stored = planned.machines.filter((m) => m.state === 'failed' && m.uuid !== exclude);
  const wasOffline = planned.machines.filter((m) => m.state === 'offline' && m.uuid !== exclude);
  const machines = planned.machines
    .filter((m) => m.uuid !== exclude)
    .map((m): DeliveryMachineWire => {
      // MOCK: the machine is back online, the kept documents go straight to it (nothing is stored on a relay: there is none).
      if (m.state === 'offline') {
        return { ...m, state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
      }
      if (m.state === 'failed') {
        return { ...m, state: 'inbox', code: 'inbox', reason: 'waiting in the relay inbox', next: 'installs by itself at its next check, nothing to do' };
      }
      // MOCK: the machine was updated meanwhile, the same documents go straight to it.
      if (m.state === 'inbox' && REFUSAL_CODES.has(m.code)) {
        const { cause: _cause, ...rest } = m;
        return { ...rest, state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
      }
      return m;
    });
  return {
    ok: true,
    subject: planned.subject,
    failed: false,
    report: {},
    text: { out: [...(stored.length > 0 ? [`[ok] ${stored.length * 2} document(s) stored by the relay for ${stored.length} machine(s)`] : []), ...wasOffline.map((m) => `[ok] Delivered directly to ${m.name} (installed, 0.1 s)`)].map((l) => `${l}\n`).join(''), err: '' },
    machines,
    retry: planned.retry,
  };
}
