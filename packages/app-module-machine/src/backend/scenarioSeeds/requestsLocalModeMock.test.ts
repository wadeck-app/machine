import { describe, expect, it } from 'vitest';
import { localModeSetNotice } from '@wadeck-app/machine-core';
import { requestsRoutes } from '../../commons/machinesRequestsMock.js';
import { requestsSetsSeed } from '../../commons/machinesRequestsSetsSeed.js';

// The scenarios of a machine in policy mode LOCAL (MACH-161): the mock answers what the real routes answer for such a machine (policyMode, the capability note, the wording of each row).

const P = '/api/modules/machine';
const MIDGARD2 = '11111111-1111-4111-8111-111111111111';
const THINK = '22222222-2222-4222-8222-222222222222';
const START = 1_800_000_000_000;

function call(routes: ReturnType<typeof requestsRoutes>, route: string, body?: unknown) {
  const handler = routes[route.replace(' ', ` ${P}`)];
  if (handler === undefined) {
    throw new Error(`no route ${route}`);
  }
  return handler({ params: {}, body }) as { status?: number; body: any };
}
const routesOf = (name: 'requests-local-peer' | 'requests-local-self') => requestsRoutes(requestsSetsSeed(name, START), () => START);

describe('requests-local-peer', () => {
  it('thinkcentre answers policyMode local, with the capability note and the local wording on its held request and its set; this machine stays admin', () => {
    const routes = routesOf('requests-local-peer');
    expect(call(routes, 'GET /requests').body.policyMode).toBe('admin');
    const { body } = call(routes, 'POST /requests/remote', { machine: THINK });
    expect(body.policyMode).toBe('local');
    expect(body.allow.available).toBe(false);
    expect(body.allow.note).toContain('manages its own allow list (policy mode local)');
    expect(body.allow.setNote).toBe(localModeSetNotice('thinkcentre'));
    expect(body.waiting.length).toBeGreaterThan(0);
    for (const w of body.waiting) {
      expect(w.nextWhere).toBe('Run it on thinkcentre: it manages its own allow list and asks its local passphrase.');
      expect(w.nextCommand).toContain('machine policy allow');
    }
    expect(body.sets).toHaveLength(1);
  });
});

describe('requests-local-self', () => {
  it('this machine answers policyMode local on its own page', () => {
    const { body } = call(routesOf('requests-local-self'), 'GET /requests');
    expect(body.policyMode).toBe('local');
    expect(body.allow.available).toBe(false);
    expect(body.waiting.length).toBeGreaterThan(0);
    expect(body.waiting[0].nextWhere).toContain('Run it on midgard2');
    expect(body.sets).toHaveLength(1);
    expect(MIDGARD2).toBeTruthy();
  });
});

describe('requests-local-mixed (MACH-233, T5): the state the owner saw', () => {
  const call2 = () => call(requestsRoutes(requestsSetsSeed('requests-local-mixed', START), () => START), 'POST /requests/remote', { machine: THINK }).body;

  it('a machine in policy mode local with a REFUSED single request (shell cmd, "machine status", about 3 h ago), a WAITING single request and a WAITING set', () => {
    const body = call2();
    expect(body.policyMode).toBe('local');
    expect(body.allow.available).toBe(false);
    expect(body.pending).toHaveLength(1);
    expect(body.pending[0]).toMatchObject({ peerText: 'yoga6', shell: 'cmd', command: 'machine status', nextCommand: 'machine policy allow --shell cmd -- "machine status"' });
    expect(body.pending[0].lastSeenText).toBe('3 h ago');
    expect(body.waiting).toHaveLength(1);
    expect(body.sets).toHaveLength(1);
  });
});
