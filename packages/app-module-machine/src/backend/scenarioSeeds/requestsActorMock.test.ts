import { assertInputDeclaration } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { checkInputPayload } from '@wadeck-app/machine-core/src/stdinInput.js';
import { describe, expect, it } from 'vitest';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { REQUESTS_SEED_NAMES, requestsSeed, type RequestsSeedName } from '../../commons/machinesRequestsSeeds.js';
import { MODULE_PREFIX } from '../../commons/mockRoutes.js';
import { SCENARIOS } from '../../commons/scenarioList.js';

interface Waiting {
  command: string;
  inputDecl?: Parameters<typeof checkInputPayload>[1];
  actorSample?: { actor: string; payload?: string };
}

const START = 1_800_000_000_000;
const waitingOf = (name: RequestsSeedName): Waiting[] => {
  const route = requestsRoutes(requestsSeed(name, START), () => START)[`GET ${MODULE_PREFIX}/requests`]!;
  return (route({ params: {}, body: undefined }).body as { waiting: Waiting[] }).waiting;
};

describe('scenario requests-actor-commands (MACH-329)', () => {
  it('is offered on the Requests page', () => {
    expect(SCENARIOS.find((s) => s.id === 'requests-actor-commands')?.pages).toEqual(['/requests']);
  });

  it('serves held requests with an actor through GET /requests: small and large, JSON and text, and none, all accepted by machine', () => {
    const rows = waitingOf('requests-actor-commands');
    expect(rows.every((r) => r.actorSample !== undefined)).toBe(true);
    const kinds = rows.map((r) => {
      const payload = r.actorSample?.payload;
      if (payload === undefined) {
        expect(r.inputDecl).toBeUndefined();
        return 'none';
      }
      const rule = r.inputDecl!;
      assertInputDeclaration(rule, r.command);
      const bytes = new TextEncoder().encode(payload);
      expect(checkInputPayload(bytes, rule)).toEqual({ ok: true });
      return `${rule.format} ${bytes.length > 20 * 1024 ? 'large' : 'small'}`;
    });
    expect(kinds.sort()).toEqual(['json large', 'json small', 'none', 'text large', 'text small']);
  });

  it('is the only scenario of the seeds with actor data', () => {
    for (const name of REQUESTS_SEED_NAMES.filter((n) => n !== 'requests-actor-commands')) {
      expect(waitingOf(name).filter((r) => r.actorSample !== undefined)).toEqual([]);
    }
  });
});
