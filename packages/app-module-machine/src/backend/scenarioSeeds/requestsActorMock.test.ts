import { assertInputDeclaration } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { checkInputPayload } from '@wadeck-app/machine-core/src/stdinInput.js';
import { describe, expect, it } from 'vitest';
// The field lists of the samples are display data of the page (machine does not know them): read where they are.
import { fieldProblems, sampleFields } from '../../../../dsl-lib-machine/src/lib/actorSample.js';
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

  it('serves commands of 3 actors: structured, free text, open JSON and no payload, all accepted by machine, the structured ones by their field list', () => {
    const open: string[] = [];
    const rows = waitingOf('requests-actor-commands');
    expect([...new Set(rows.map((r) => r.actorSample?.actor))].sort()).toEqual(['flow', 'queue', 'task']);
    expect(rows.filter((r) => r.actorSample?.payload === undefined)).toHaveLength(1);
    for (const r of rows) {
      const fields = sampleFields(r.command);
      const payload = r.actorSample?.payload;
      if (payload === undefined) {
        expect(r.inputDecl).toBeUndefined();
        expect(fields).toEqual([]);
        continue;
      }
      const rule = r.inputDecl!;
      assertInputDeclaration(rule, r.command);
      expect(checkInputPayload(new TextEncoder().encode(payload), rule)).toEqual({ ok: true });
      if (typeof fields === 'string') {
        expect(rule.format).toBe(fields);
        open.push(fields);
        continue;
      }
      expect(rule.format).toBe('json');
      expect(fieldProblems(fields, JSON.parse(payload)), r.command).toEqual([]);
      // The same list as a signed field list: machine itself accepts the sample.
      const closed = { ...rule, fields } as typeof rule;
      assertInputDeclaration(closed, r.command);
      expect(checkInputPayload(new TextEncoder().encode(payload), closed), r.command).toEqual({ ok: true });
    }
    // The two text ones: a note and a CSV.
    expect(open.sort()).toEqual(['json', 'text', 'text']);
  });

  it('is the only scenario of the seeds with actor data', () => {
    for (const name of REQUESTS_SEED_NAMES.filter((n) => n !== 'requests-actor-commands')) {
      expect(waitingOf(name).filter((r) => r.actorSample !== undefined)).toEqual([]);
    }
  });
});
