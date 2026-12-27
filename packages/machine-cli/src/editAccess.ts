import { withPeerSession } from './cliRequestsRemote.js';
import { resolveTrustedPeer } from './cliWake.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import type { SessionRunner } from './editBase.js';
import { SELF_ADVICE } from './selfAdvice.js';

/** The connection of an admin edit to `reference` (a machine the command already resolved): wake included, one session per call, always closed. */
export function sessionRunnerFor(ctx: CommandContext, reference: string): SessionRunner {
  return async (use) => {
    const trusted = resolveTrustedPeer(ctx, reference, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.peerOnly);
    if ('exit' in trusted) {
      return { ok: false, error: `"${reference}" is not a trusted peer that can be dialled (reported above)` };
    }
    return withPeerSession(ctx, trusted, use);
  };
}
