import { reportAdminFailure } from './adminFailure.js';
import type { AllowApi } from './allowFlow.js';
import { isDeliveryMachine, type DeliveryMachine } from './approvalResult.js';
import { wakeTargets } from './policyReadFlow.js';

// "Retry delivery" of an approval or a revocation (admin-ui.md, "Result and progress UX"): the daemon of the admin machine still holds the signed and sealed documents
// the page gave it (in memory only) and sends again what was not stored. No passphrase and no key: nothing is signed here. The route is `POST /delivery-retry`, body
// exactly `{ uuid }` (the approved or revoked machine), the answer has the shape of the first delivery.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the daemon answers for a delivery (`approveDistribute`, `revokeApply`, `retryDelivery`): the structure the dialog shows, and the report in the words of the CLI. */
export interface DeliveryAnswer {
  failed: boolean;
  text: { out: string; err: string };
  machines: DeliveryMachine[];
  retry: string;
  /** The machines this retry could not reach either (a policy Allow to an offline machine, #279): nothing was delivered to them. Absent when none (or an older daemon). */
  stillOffline?: Array<{ uuid: string; name: string }>;
  /** Set by the page (MACH-361): why a machine that still has no document did not wake. Also a `[warn]` line of `text.err`. */
  notWoken?: string;
}

/** Nobody holds a document for it (no relay copy, no carrier): it gets it only while it is awake. */
const needsAwake = (m: DeliveryMachine): boolean => (m.state === 'offline' || m.state === 'failed') && m.heldBy === undefined;

/** The answer of the module for a delivery, checked; `undefined` when it has another shape (an older module or daemon). */
export function readDeliveryAnswer(answer: unknown): DeliveryAnswer | undefined {
  if (!isObject(answer) || !isObject(answer['text']) || typeof answer['text']['out'] !== 'string' || typeof answer['text']['err'] !== 'string' || typeof answer['failed'] !== 'boolean' || typeof answer['retry'] !== 'string') {
    return undefined;
  }
  const machines = answer['machines'];
  if (!Array.isArray(machines) || !machines.every(isDeliveryMachine)) {
    return undefined;
  }
  const still = answer['stillOffline'];
  if (still !== undefined && !(Array.isArray(still) && still.every((m) => isObject(m) && typeof m['uuid'] === 'string' && typeof m['name'] === 'string'))) {
    return undefined;
  }
  const stillOffline = still === undefined ? [] : (still as Array<{ uuid: string; name: string }>).map((m) => ({ uuid: m.uuid, name: m.name }));
  return { failed: answer['failed'], text: { out: answer['text']['out'], err: answer['text']['err'] }, machines, retry: answer['retry'], ...(stillOffline.length > 0 ? { stillOffline } : {}) };
}

/**
 * Asks the daemon to send again what was not delivered for the machine `uuid`. Rejects with the sentence of whoever refused (nothing held any more because the daemon
 * restarted, no admin relay token, an expired document: each names the fix and the terminal command), or when the answer is of another shape.
 * `machines` is the last report: those nobody holds a document for are woken first (MACH-361; the daemon skips the left-aside ones and those with no wake setup).
 */
export async function postDeliveryRetry(api: AllowApi, uuid: string, machines: readonly DeliveryMachine[]): Promise<DeliveryAnswer> {
  const failedWakes = await wakeTargets(api, machines.filter(needsAwake));
  let answer: DeliveryAnswer | undefined;
  try {
    answer = readDeliveryAnswer(await api.post('/delivery-retry', { uuid }));
  } catch (e) {
    // The retry was refused or did not reach the daemon: ONE audit line (decision 125), the error is thrown again with its note.
    await reportAdminFailure(api, { action: 'delivery-retry', target: { uuid } }, e, 'send');
    throw e;
  }
  if (answer === undefined) {
    throw new Error('the module backend sent an unexpected answer for the new delivery: the page and the module are not the same version: update the machine module (`app-core-cli update`), reload the page, or run the terminal command shown in "Details"');
  }
  const notWoken = answer.machines
    .filter((m) => needsAwake(m) && failedWakes.has(m.uuid))
    .map((m) => `${m.name} did not wake: ${failedWakes.get(m.uuid) as string}`)
    .join('\n');
  if (notWoken === '') {
    return answer;
  }
  const warnings = notWoken.split('\n').map((line) => `[warn] ${line}\n`).join('');
  return { ...answer, text: { out: answer.text.out, err: `${answer.text.err}${warnings}` }, notWoken };
}
