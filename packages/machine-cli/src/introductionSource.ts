import type { IntroductionSource } from './adminApprove.js';
import { daemonCall } from './adminInvite.js';
import type { IntroductionCandidacy } from './introductionService.js';

/** The introduction window of the daemon of this machine, as `machine admin approve` reads and answers it (the daemon owns the window and the waiting session). */
export function introductionSourceVia(configDir: string): IntroductionSource {
  return {
    async list() {
      const answer = await daemonCall<{ ok: true; candidacies: IntroductionCandidacy[] }>(configDir, 'introductionCandidacies');
      if (answer.ok) {
        return { candidacies: answer.candidacies };
      }
      return { candidacies: [], unavailable: answer.message };
    },
    async deliver(id, document) {
      const answer = await daemonCall<{ ok: true }>(configDir, 'introductionDeliver', { id, document });
      if (!answer.ok) {
        throw new Error(answer.message);
      }
    },
    async finish(id) {
      await daemonCall(configDir, 'introductionFinish', { id });
    },
    async decide(id, decision) {
      const answer = await daemonCall<{ ok: true }>(configDir, 'introductionDecide', { id, ...decision });
      if (!answer.ok) {
        throw new Error(answer.message);
      }
    },
  };
}
