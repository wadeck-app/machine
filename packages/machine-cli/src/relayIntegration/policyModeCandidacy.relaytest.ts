import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorld, type World } from './world.js';

// RELEASE R1 of policy-mode-exposure.md (decision 135) against the REAL relay (server.js of poc-node, started by the helper of that repository from a temporary copy with its
// own empty data): the candidacy carries `policyMode`, the relay stores it and lists it back, and the admin sees it. Needs a relay that has poc-node 73b4465 (an older one
// answers 400 naming the field, which `join` reports with a [warn] and a repost: that fallback is covered by the fake relay tests).

let w: World;
let desktop: string;
let laptop: string;

beforeAll(async () => {
  w = await startWorld('policymode');
  desktop = w.machineDir('desktop');
  laptop = w.machineDir('laptop');
});
afterAll(async () => {
  await w.stop();
});

describe('the candidacy carries the allow list type through the real relay', () => {
  it('the first machine is set up (the Allow list question is answered with Enter: the admin)', async () => {
    const r = await w.run('desktop', desktop, ['setup', w.relay.url], { hostname: 'Desktop', visible: [''] });
    expect(r.code, r.err).toBe(0);
  });

  it('join --no-wait --policy local: no [warn], the relay stores policyMode local and lists it back with the candidacy', async () => {
    const r = await w.run('laptop', laptop, ['join', w.relay.url, '--no-wait', '--policy', 'local'], { hostname: 'Laptop' });
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toContain('does not carry the allow-list type');
    expect(r.out).toContain('allow list chosen: local');
    const listed = await fetch(`${w.relay.url}/api/machines/candidacies`, { headers: { authorization: `Bearer ${w.relay.adminToken}` } });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { candidacies: Array<{ name: string; policyMode?: string }> };
    expect(body.candidacies.map((c) => [c.name, c.policyMode])).toEqual([['laptop', 'local']]);
  });

  it('the admin sees it before the passphrase: the bare `machine admin` list and the details of `machine admin approve`', async () => {
    const list = await w.run('desktop', desktop, ['admin']);
    expect(list.code, list.err).toBe(0);
    expect(list.out).toMatch(/laptop.*allow list local/);
    const declined = await w.run('desktop', desktop, ['admin', 'approve'], { visible: ['n'] });
    expect(declined.out).toContain('candidate chose allow list: local');
    expect(declined.out).toContain('will manage its own allow list');
    expect(declined.out.indexOf('candidate chose allow list: local')).toBeLessThan(declined.out.indexOf('Enter the admin passphrase') === -1 ? Number.MAX_SAFE_INTEGER : declined.out.indexOf('Enter the admin passphrase'));
  });
});
