import type { AllowApi, AllowResult } from './allowFlow.js';
import { distributionOf, type PageDistribution } from './pageDelivery.js';
import { postDeliveryRetry } from './deliveryRetry.js';

// "Retry delivery" of a policy Allow whose target was offline (#279, relay-free.md section 10): the daemon retained the signed policy in memory, the page asks it to deliver it
// again, without a passphrase (nothing is signed here). Three answers: delivered (the flow ends), still offline (the button stays), nothing retained (the daemon restarted: the
// terminal command is the way).

export type OfflineRetryOutcome =
  | { kind: 'delivered'; distribution: PageDistribution }
  | { kind: 'still-offline'; distribution: PageDistribution; names: string[] }
  | { kind: 'nothing-retained'; message: string; command?: string };

/** The terminal command the daemon put in the offline sentence ("... or run `machine admin distribute --policy <file>` ..."). Undefined from an older daemon: the page does not invent a path. */
export function offlineRetryCommand(result: AllowResult): string | undefined {
  return /run `(machine admin distribute --policy [^`]+)`/.exec(result.deliveryText?.text ?? '')?.[1];
}

const reasonOf = (e: unknown): unknown => (typeof e === 'object' && e !== null ? ((e as { reason?: unknown }).reason ?? (e as { kind?: unknown }).kind) : undefined);

/** Asks the daemon to deliver the retained policy of `result.target`. Rejects with the sentence of any refusal other than "nothing retained". */
export async function retryOfflineAllow(api: AllowApi, result: AllowResult): Promise<OfflineRetryOutcome> {
  let answer;
  try {
    answer = await postDeliveryRetry(api, result.target.uuid);
  } catch (e) {
    if (reasonOf(e) === 'nothing-retained') {
      const command = offlineRetryCommand(result);
      return { kind: 'nothing-retained', message: (e as Error).message, ...(command !== undefined ? { command } : {}) };
    }
    throw e;
  }
  const retry = answer.retry;
  const distribution = distributionOf(answer, '', retry, [], '');
  const names = (answer.stillOffline ?? []).map((m) => m.name);
  return names.length > 0 ? { kind: 'still-offline', distribution, names } : { kind: 'delivered', distribution };
}
