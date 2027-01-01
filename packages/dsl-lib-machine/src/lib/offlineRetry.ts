import type { AllowApi, AllowResult } from './allowFlow.js';
import { distributionOf, type PageDistribution } from './pageDelivery.js';
import { postDeliveryRetry } from './deliveryRetry.js';

// "Retry delivery" of a policy Allow whose target was offline (#279, relay-free.md section 10): the daemon retained the signed policy in memory, the page asks it to deliver it
// again, without a passphrase (nothing is signed here). Three answers: delivered (the flow ends), still offline (the button stays), nothing retained (the daemon restarted: the
// terminal command is the way).

export type OfflineRetryOutcome =
  | { kind: 'delivered'; distribution: PageDistribution }
  | { kind: 'still-offline'; distribution: PageDistribution; names: string[]; notWoken?: string }
  | { kind: 'nothing-retained'; message: string; command?: string };

/** The terminal command the daemon put in the offline sentence ("... or run `machine admin resend --policy <file>` ..."). Undefined from an older daemon: the page does not invent a path. */
export function offlineRetryCommand(result: AllowResult): string | undefined {
  return /run `(machine admin resend --policy [^`]+)`/.exec(result.deliveryText?.text ?? '')?.[1];
}

const reasonOf = (e: unknown): unknown => (typeof e === 'object' && e !== null ? ((e as { reason?: unknown }).reason ?? (e as { kind?: unknown }).kind) : undefined);

/**
 * The fetcher of the shell throws an Error with the message and the status ONLY (the `kind` of the module answer is lost), so a real page never carries the reason. The 409
 * of "nothing retained" is then told from the other 409s (no admin key, no admin token) by the words of the daemon (machine-cli deliveryRetry.ts).
 */
const NOTHING_RETAINED_WORDS = /keeps no documents to send again/;
const isNothingRetained = (e: unknown): boolean =>
  reasonOf(e) === 'nothing-retained' || (typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 409 && NOTHING_RETAINED_WORDS.test((e as Error).message));

/** Asks the daemon to deliver the retained policy of `result.target`. Rejects with the sentence of any refusal other than "nothing retained". */
export async function retryOfflineAllow(api: AllowApi, result: AllowResult): Promise<OfflineRetryOutcome> {
  let answer;
  try {
    // The Allow was not delivered and nobody holds it: the target itself must be awake.
    answer = await postDeliveryRetry(api, result.target.uuid, [{ ...result.target, state: 'offline', code: 'unreachable', reason: '', next: '' }]);
  } catch (e) {
    if (isNothingRetained(e)) {
      const command = offlineRetryCommand(result);
      return { kind: 'nothing-retained', message: (e as Error).message, ...(command !== undefined ? { command } : {}) };
    }
    throw e;
  }
  const retry = answer.retry;
  const distribution = distributionOf(answer, '', retry, [], '');
  const names = (answer.stillOffline ?? []).map((m) => m.name);
  const woken = answer.notWoken === undefined ? {} : { notWoken: answer.notWoken };
  return names.length > 0 ? { kind: 'still-offline', distribution, names, ...woken } : { kind: 'delivered', distribution };
}
