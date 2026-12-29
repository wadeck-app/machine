import { decryptAdminKey, type AdminKeyEnvelope } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { adminKeyHint, buildNoticeRecipients, unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import type { NoticeRecipientsApplyAnswer, NoticeRecipientsContextAnswer } from '../../commons/noticeRecipientsState.js';
import { readAdminKeyHint } from '../../../../dsl-lib-machine/src/lib/allowFlow.js';
import { checkApprovable, loadApproveContext, signAndApprove, type ApproveRow } from '../../../../dsl-lib-machine/src/lib/approveFlow.js';
import { loadAliasesContext, previewAliasChange, signAndChangeAlias } from '../../../../dsl-lib-machine/src/lib/aliasesFlow.js';
import { loadRenameContext, signAndRename } from '../../../../dsl-lib-machine/src/lib/renameFlow.js';
import { loadRevokeContext, signAndRevoke } from '../../../../dsl-lib-machine/src/lib/revokeFlow.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { candidaciesRoutes } from '../../commons/candidaciesMock.js';
import type { CandidaciesState } from '../../commons/candidaciesState.js';
import { machinesRoutes } from '../../commons/machinesMock.js';
import { machinesSeed, type MachinesSeedName } from '../../commons/machinesSeeds.js';
import type { MachinesAnswer } from '../../commons/machinesState.js';
import { MODULE_PREFIX, type MockRoutes } from '../../commons/mockRoutes.js';
import type { CandidaciesAnswer } from '../../commons/routeContracts.js';
import { SCENARIO_PASSPHRASE, SCENARIOS } from '../../commons/scenarioList.js';
import { KEYS, NOW } from './seedBuilders.testUtil.js';

// The scenarios where something can be signed run the REAL code of the page (unlock, assertPinnedKey, buildApproval / buildDistribution / buildRevocation, the
// delivery summary) against the mock routes, with the PUBLISHED passphrase of the throwaway scenario key: the result views can be reached in a browser. The mock
// POST routes verify nothing beyond the shape, so what is proved here is that the page's own signing path accepts the seeds end to end.

const PASSPHRASE = 'scenario-passphrase-2026';
const SEEDS_DIR = fileURLToPath(new URL('../../commons/scenarioSeeds/', import.meta.url));
const seed = (name: string): CandidaciesState => JSON.parse(readFileSync(`${SEEDS_DIR}${name}.json`, 'utf8')) as CandidaciesState;

interface Recorded { method: string; path: string; body?: unknown }

// The AllowApi of the page, answered by the mock routes (a status of 400 or more rejects with the message, as the shell's fetcher does).
function apiOver(routes: MockRoutes): { api: { elevate(): Promise<void>; get(p: string): Promise<unknown>; post(p: string, b: unknown): Promise<unknown> }; sent: Recorded[] } {
  const sent: Recorded[] = [];
  const call = (method: string, path: string, body?: unknown): unknown => {
    sent.push({ method, path, body });
    for (const [key, handler] of Object.entries(routes)) {
      const [m, pattern] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1 + MODULE_PREFIX.length)];
      const names: string[] = [];
      const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_x, n: string) => { names.push(n); return '([^/]+)'; })}$`);
      const found = regex.exec(path);
      if (m !== method || found === null) {
        continue;
      }
      const params = Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(found[i + 1] as string)]));
      const out = handler({ params, body });
      if ((out.status ?? 200) >= 400) {
        throw new Error((out.body as { error: string }).error);
      }
      return out.body;
    }
    throw new Error(`the scenario answers no route ${method} ${path}`);
  };
  return { api: { async elevate() {}, async get(p) { return call('GET', p); }, async post(p, b) { return call('POST', p, b); } }, sent };
}

/** What a refusal posts besides the audit report of the failed action (decision 125): nothing signed, nothing delivered. */
const postedExceptAudit = (sent: Recorded[]): Recorded[] => sent.filter((s) => s.method === 'POST' && s.path !== '/admin-action-failed');
const auditReports = (sent: Recorded[]): Array<{ action: string; stage: string; message: string }> => sent.filter((s) => s.path === '/admin-action-failed').map((s) => s.body as { action: string; stage: string; message: string });

describe('the throwaway admin key of the scenarios', () => {
  it('is published: the constant of the scenario list is the passphrase the hints give', () => {
    expect(SCENARIO_PASSPHRASE).toBe(PASSPHRASE);
  });

  it('the file served by the scenarios unlocks with it and is the admin key every seed registration is signed by; its hint says what it is', async () => {
    for (const file of [seed('one-pending').adminKeyFile, machinesSeed('two-trusted-peers').adminKeyFile]) {
      const envelope = JSON.parse(file) as AdminKeyEnvelope;
      expect(envelope.publicKey).toBe(KEYS.admin.publicKey);
      expect(Buffer.from(decryptAdminKey(envelope, PASSPHRASE).privateKeyPkcs8).equals(Buffer.from(KEYS.admin.privateKeyPkcs8))).toBe(true);
      expect(adminKeyHint(file)).toContain('scenario key');
      expect(adminKeyHint(file)).toContain('trusted by nothing');
    }
  });

  it('every scenario where something can be signed publishes the passphrase in its hint, and none still says placeholder', () => {
    // "Add a machine" opens a window that grants no right: nothing is signed in its scenarios. The Networks page signs nothing either. Every row of requests-actor-commands is a sample (MACH-329).
    const signable = SCENARIOS.filter((s) => !s.id.startsWith('introduction-') && !s.id.startsWith('networks-') &&!['empty', 'relay-error-503', 'relay-unreachable-502', 'internal-error-500', 'pending-with-problems', 'candidate-expired', 'approval-codes-recallable', 'only-this-machine', 'activity-several', 'requests-actor-commands', 'requests-sets-unreadable', 'signer-extension-absent', 'signer-extension-present', 'signer-extension-outdated', 'signer-extension-refreshed', 'signer-extension-outdated-no-update', 'signer-extension-no-clockbound'].includes(s.id));
    expect(signable.length).toBe(79);
    for (const s of signable) expect(s.hint, s.id).toContain(`passphrase ${PASSPHRASE}`);
    for (const s of SCENARIOS) expect(s.hint, s.id).not.toMatch(/placeholder/i);
  });
});

describe('Approve, by the real code of the page, with the published passphrase', () => {
  const NOW_S = NOW;
  const open = async (name: string) => {
    const routes = candidaciesRoutes(seed(name), () => NOW_S);
    const rig = apiOver(routes);
    const list = (await rig.api.get('/candidacies')) as CandidaciesAnswer;
    const row = list.candidacies.find((r) => r.canApprove) as unknown as ApproveRow;
    const context = await loadApproveContext(rig.api as never, row);
    return { routes, rig, row, context };
  };

  it.each([
    ['one-pending', 'delivered', 'none'],
    ['approve-result-delivered', 'delivered', 'delivered'],
    ['approve-result-partial', 'delivered', 'partial'],
    ['approve-result-offline', 'delivered', 'offline'],
    ['approve-result-refused', 'delivered', 'refused'],
    ['approve-result-failed', 'partial', 'failed'],
    ['approve-result-with-aliases', 'delivered', 'delivered'],
  ] as const)('%s: reaches the result with the security code and one line per machine', async (name, status, plan) => {
    const { rig, row, context } = await open(name);
    const checked = await checkApprovable(row, context);
    const result = await signAndApprove(rig.api as never, context, row, PASSPHRASE, NOW_S, {});
    expect(result.finalCode).toBe(checked.finalCode);
    expect(result.finalCode).toMatch(/^\d{5}( \d{5}){4}$/);
    expect(rig.sent.map((s) => `${s.method} ${s.path}`).slice(-3)).toEqual(['GET /admin-key', `POST /candidacies/${row.id}/approve`, 'POST /approve-distribute']);
    if (plan === 'none') {
      // The mock plans a delivery to the candidate itself even when nobody else is trusted.
      expect(result.distribution.machines.length).toBeGreaterThan(0);
    } else {
      expect(result.distribution.machines.map((m) => m.state)).toEqual(plan === 'delivered' ? ['delivered', 'delivered'] : plan === 'partial' || plan === 'refused' ? ['inbox', 'delivered'] : plan === 'offline' ? ['offline', 'delivered'] : ['failed', 'failed']);
    }
    expect(result.distribution.status).toBe(status);
  });

  it('with a stored list the page seals it as it is to the new machine only; without one it sends no aliases document', async () => {
    for (const [name, expected] of [['approve-result-with-aliases', 1], ['approve-result-delivered', 0]] as const) {
      const { rig, row, context } = await open(name);
      await signAndApprove(rig.api as never, context, row, PASSPHRASE, NOW_S, {});
      const distribute = rig.sent.filter((x) => x.path === '/approve-distribute').at(-1)?.body as { documents: Array<{ body: { kind: string; to: string } }> };
      const aliasDocs = distribute.documents.filter((d) => d.body.kind === 'aliases');
      expect(aliasDocs, name).toHaveLength(expected);
      for (const d of aliasDocs) expect(d.body.to).toBe(row.uuid);
    }
  });

  it('the approval changes the next list: the row is approved', async () => {
    const { rig, row, context, routes } = await open('approve-result-delivered');
    await signAndApprove(rig.api as never, context, row, PASSPHRASE, NOW_S, {});
    const after = (await apiOver(routes).api.get('/candidacies')) as CandidaciesAnswer;
    expect(after.candidacies[0]).toMatchObject({ relayStatus: 'approved', canApprove: false });
  });

  it('a wrong passphrase is the normal refusal of the page, and nothing is posted', async () => {
    const { rig, row, context } = await open('one-pending');
    await expect(signAndApprove(rig.api as never, context, row, 'another passphrase of twelve', NOW_S, {})).rejects.toThrow('admin key file: wrong passphrase or damaged key file');
    expect(postedExceptAudit(rig.sent)).toEqual([]);
    expect(auditReports(rig.sent)).toHaveLength(1);
    expect(auditReports(rig.sent)[0]).toMatchObject({ stage: 'sign', message: expect.stringContaining('wrong passphrase') });
  });

  it('the page reads the hint of the key from the route', async () => {
    const { rig } = await open('one-pending');
    expect(await readAdminKeyHint(rig.api as never)).toContain('scenario key');
  });
});

describe('Revoke, by the real code of the page, with the published passphrase', () => {
  const open = async (name: MachinesSeedName) => {
    const routes = machinesRoutes(machinesSeed(name));
    const rig = apiOver(routes);
    const list = (await rig.api.get('/machines')) as MachinesAnswer;
    const row = list.machines.find((m) => m.name === 'mac-m2') ?? list.machines.find((m) => !m.self);
    if (row === undefined) {
      throw new Error(`${name}: no peer to revoke`);
    }
    const context = await loadRevokeContext(rig.api as never, row as never);
    return { routes, rig, row, context };
  };

  it.each([
    ['revoke-delivered', 'delivered', ['delivered']],
    ['revoke-partial', 'delivered', ['inbox']],
    // No relay: the peer that stays cannot be reached: state offline, the status stays delivered (nothing failed), the retry delivers it.
    ['revoke-offline', 'delivered', ['offline']],
    ['revoke-failed', 'partial', ['failed']],
    // The revoked machine is never in the list of the machines told (phase A, UX review 7): when the relay could not remove it, its name is `notRemoved`.
    ['relay-unreachable', 'partial', ['failed']],
  ] as const)('%s: reaches the result with the per-machine lines', async (name, status, states) => {
    const { rig, row, context } = await open(name);
    const result = await signAndRevoke(rig.api as never, context, PASSPHRASE, NOW, {});
    expect(rig.sent.map((s) => `${s.method} ${s.path}`).slice(-2)).toEqual(['GET /admin-key', 'POST /revoke']);
    expect(result.name).toBe(row.name);
    expect(result.distribution.machines.map((m) => m.state)).toEqual(states);
    expect(result.distribution.status).toBe(status);
  });

  it('the revocation changes the next list: the peer is gone', async () => {
    const { rig, context, routes } = await open('revoke-delivered');
    await signAndRevoke(rig.api as never, context, PASSPHRASE, NOW, {});
    const after = (await apiOver(routes).api.get('/machines')) as MachinesAnswer;
    expect(after.machines.map((m) => m.name)).not.toContain('mac-m2');
  });

  it('a wrong passphrase is the normal refusal of the page, and nothing is posted', async () => {
    const { rig, context } = await open('two-trusted-peers');
    await expect(signAndRevoke(rig.api as never, context, 'another passphrase of twelve', NOW, {})).rejects.toThrow('admin key file: wrong passphrase or damaged key file');
    expect(postedExceptAudit(rig.sent)).toEqual([]);
    expect(auditReports(rig.sent)).toHaveLength(1);
    expect(auditReports(rig.sent)[0]).toMatchObject({ stage: 'sign', message: expect.stringContaining('wrong passphrase') });
  });
});

describe('Rename, by the real code of the page, with the published passphrase', () => {
  const open = async (name: MachinesSeedName) => {
    const routes = machinesRoutes(machinesSeed(name));
    const rig = apiOver(routes);
    const list = (await rig.api.get('/machines')) as MachinesAnswer;
    const row = list.machines.find((m) => m.name === 'mac-m2');
    if (row === undefined) {
      throw new Error(`${name}: no mac-m2 to rename`);
    }
    const context = await loadRenameContext(rig.api as never, row as never);
    return { routes, rig, row, context };
  };

  it.each([
    ['rename-delivered', 'delivered', ['delivered', 'delivered']],
    ['rename-partial', 'partial', ['delivered', 'failed']],
    ['rename-offline', 'delivered', ['delivered', 'offline']],
    ['rename-failed', 'partial', ['failed', 'failed']],
  ] as const)('%s: signs the new registration and reaches the result with the per-machine lines', async (name, status, states) => {
    const { rig, context } = await open(name);
    const result = await signAndRename(rig.api as never, context, 'box', PASSPHRASE, NOW, {});
    expect(rig.sent.map((s) => `${s.method} ${s.path}`).slice(-2)).toEqual(['GET /admin-key', 'POST /rename']);
    expect([result.oldName, result.newName]).toEqual(['mac-m2', 'box']);
    expect(result.distribution.machines.map((m) => m.state)).toEqual(states);
    expect(result.distribution.status).toBe(status);
  });

  it('the rename changes the next list, and a partial delivery is delivered by the retry without a passphrase', async () => {
    const { rig, context, routes } = await open('rename-partial');
    const result = await signAndRename(rig.api as never, context, 'My Box', PASSPHRASE, NOW, {});
    const after = (await apiOver(routes).api.get('/machines')) as MachinesAnswer;
    expect(after.machines.map((m) => m.name)).toEqual(['midgard2', 'thinkcentre', 'my-box']);
    const again = await (result.retryDelivery as () => Promise<{ status: string; machines: Array<{ state: string }> }>)();
    expect([again.status, again.machines.map((m) => m.state)]).toEqual(['delivered', ['delivered', 'inbox']]);
  });

  it('a refused name never reaches the key: nothing is read or posted', async () => {
    const { rig, context } = await open('rename-delivered');
    const before = rig.sent.length;
    await expect(signAndRename(rig.api as never, context, 'think-centre', PASSPHRASE, NOW, {})).rejects.toThrow(/only by hyphens.*Nothing was signed/);
    await expect(signAndRename(rig.api as never, context, 'work', PASSPHRASE, NOW, {})).rejects.toThrow(/network alias.*Nothing was signed/);
    // Only the two audit reports of the two refusals went out: no key file read, nothing signed.
    expect(rig.sent.slice(before).map((s) => s.path)).toEqual(['/admin-action-failed', '/admin-action-failed']);
  });

  it('a wrong passphrase is the normal refusal of the page, and nothing is posted', async () => {
    const { rig, context } = await open('rename-delivered');
    await expect(signAndRename(rig.api as never, context, 'box', 'another passphrase of twelve', NOW, {})).rejects.toThrow('admin key file: wrong passphrase or damaged key file');
    expect(postedExceptAudit(rig.sent)).toEqual([]);
    expect(auditReports(rig.sent)).toHaveLength(1);
    expect(auditReports(rig.sent)[0]).toMatchObject({ stage: 'sign', message: expect.stringContaining('wrong passphrase') });
  });
});

describe('Rename of THIS machine, by the real code of the page, with the published passphrase', () => {
  const open = async (name: MachinesSeedName) => {
    const routes = machinesRoutes(machinesSeed(name));
    const rig = apiOver(routes);
    const list = (await rig.api.get('/machines')) as MachinesAnswer;
    const row = list.machines.find((m) => m.self);
    if (row === undefined) {
      throw new Error(`${name}: no row for this machine`);
    }
    const context = await loadRenameContext(rig.api as never, row as never);
    return { routes, rig, row, context };
  };

  it('rename-self-delivered: the page plans from the self block, signs the registration and one peer document per peer, posts no notice list, and reaches the delivered result', async () => {
    const { rig, context, routes } = await open('rename-self-delivered');
    expect(context.current).toBeNull();
    const result = await signAndRename(rig.api as never, context, 'Main', PASSPHRASE, NOW, {});
    expect(rig.sent.map((s) => `${s.method} ${s.path}`).slice(-2)).toEqual(['GET /admin-key', 'POST /rename']);
    const posted = rig.sent.at(-1)?.body as { noticeRecipients: unknown; documents: Array<{ body: { kind: string } }> };
    expect(posted.noticeRecipients).toBeNull();
    expect(posted.documents.map((d) => d.body.kind)).toEqual(['peer', 'peer']);
    expect([result.oldName, result.newName]).toEqual(['midgard2', 'main']);
    expect(result.distribution.status).toBe('delivered');
    expect(result.distribution.machines.map((m) => m.state)).toEqual(['delivered', 'delivered']);
    const after = (await apiOver(routes).api.get('/machines')) as MachinesAnswer;
    expect(after.machines.map((m) => m.name)).toEqual(['main', 'thinkcentre', 'mac-m2']);
  });

  it('a name used by a peer never reaches the key', async () => {
    const { rig, context } = await open('rename-self-delivered');
    const before = rig.sent.length;
    await expect(signAndRename(rig.api as never, context, 'thinkcentre', PASSPHRASE, NOW, {})).rejects.toThrow(/already used by machine "thinkcentre".*Nothing was signed/s);
    expect(rig.sent.slice(before).map((s) => s.path)).toEqual(['/admin-action-failed']);
  });

  it('only-this-machine: this machine can be renamed with nobody to tell', async () => {
    const { rig, context } = await open('only-this-machine');
    const result = await signAndRename(rig.api as never, context, 'main', PASSPHRASE, NOW, {});
    expect(result.distribution.machines).toEqual([]);
    expect(result.newName).toBe('main');
  });
});

describe('Network aliases, by the real code of the page, with the published passphrase', () => {
  const MAC = '33333333-3333-4333-8333-333333333333';
  const THINK = '22222222-2222-4222-8222-222222222222';
  const open = async (name: MachinesSeedName) => {
    const routes = machinesRoutes(machinesSeed(name));
    const rig = apiOver(routes);
    const context = await loadAliasesContext(rig.api as never);
    return { routes, rig, context };
  };

  it('alias-set: the held list verifies against the pinned key (the page accepts it), and adding an alias reaches the delivered result', async () => {
    const { rig, context, routes } = await open('alias-set');
    expect(context.current?.body.entries.map((e) => e.alias)).toEqual(['tc', 'work']);
    const result = await signAndChangeAlias(rig.api as never, context, { action: 'set', alias: 'box', uuid: MAC }, PASSPHRASE, NOW, {});
    expect(rig.sent.map((s) => `${s.method} ${s.path}`).slice(-2)).toEqual(['GET /admin-key', 'POST /aliases']);
    expect(result.distribution.status).toBe('delivered');
    expect(result.entries.map((e) => e.alias)).toEqual(['box', 'tc', 'work']);
    const next = await loadAliasesContext(apiOver(routes).api as never);
    expect(next.current?.body.entries.map((e) => e.alias)).toEqual(['box', 'tc', 'work']);
  });

  it('alias-conflict: a machine name and a lookalike are refused before the passphrase; tc for thinkcentre (already the alias of mac-m2) is refused with the fix (remove it first)', async () => {
    const { rig, context } = await open('alias-conflict');
    expect(previewAliasChange(context, { action: 'set', alias: 'thinkcentre', uuid: MAC })).toMatchObject({ ok: false });
    expect(previewAliasChange(context, { action: 'set', alias: 'think-centre', uuid: MAC })).toMatchObject({ ok: false });
    const taken = previewAliasChange(context, { action: 'set', alias: 'tc', uuid: THINK });
    expect(taken).toMatchObject({ ok: false });
    expect((taken as { message: string }).message).toMatch(/already points to machine "mac-m2".*machine admin alias rm tc/);
    expect(previewAliasChange(context, { action: 'set', alias: 'tc', uuid: MAC })).toMatchObject({ ok: true, changed: false });
    const result = await signAndChangeAlias(rig.api as never, context, { action: 'set', alias: 'box', uuid: MAC }, PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('delivered');
  });

  it('alias-remove: removing an alias signs the list without it', async () => {
    const { rig, context } = await open('alias-remove');
    const result = await signAndChangeAlias(rig.api as never, context, { action: 'rm', alias: 'work' }, PASSPHRASE, NOW, {});
    expect(result.entries.map((e) => e.alias)).toEqual(['box']);
    expect(result.distribution.status).toBe('delivered');
  });

  it('alias-partial: the retry (reserved uuid, no passphrase) delivers what failed', async () => {
    const { rig, context } = await open('alias-partial');
    const result = await signAndChangeAlias(rig.api as never, context, { action: 'set', alias: 'box', uuid: MAC }, PASSPHRASE, NOW, {});
    expect(result.distribution.status).toBe('partial');
    const again = await (result.retryDelivery as () => Promise<{ status: string }>)();
    expect(again.status).toBe('delivered');
  });

  it('alias-offline: mac-m2 is offline (status delivered, nothing failed), and the retry (reserved uuid, no passphrase) delivers it', async () => {
    const { rig, context } = await open('alias-offline');
    const result = await signAndChangeAlias(rig.api as never, context, { action: 'set', alias: 'box', uuid: MAC }, PASSPHRASE, NOW, {});
    expect(result.distribution.machines.map((m) => m.state)).toEqual(['delivered', 'offline']);
    expect(result.distribution.status).toBe('delivered');
    const again = await (result.retryDelivery as () => Promise<{ status: string; machines: Array<{ state: string }> }>)();
    expect(again.machines.map((m) => m.state)).toEqual(['delivered', 'delivered']);
  });

  it('a wrong passphrase is the normal refusal of the page, and nothing is posted', async () => {
    const { rig, context } = await open('alias-set');
    await expect(signAndChangeAlias(rig.api as never, context, { action: 'set', alias: 'box', uuid: MAC }, 'another passphrase of twelve', NOW, {})).rejects.toThrow('admin key file: wrong passphrase or damaged key file');
    expect(postedExceptAudit(rig.sent)).toEqual([]);
    expect(auditReports(rig.sent)).toHaveLength(1);
    expect(auditReports(rig.sent)[0]).toMatchObject({ stage: 'sign', message: expect.stringContaining('wrong passphrase') });
  });
});

describe('Notice recipients, by the real builder of the page, with the published passphrase', () => {
  // The page builds the list with `buildNoticeRecipients` (machine-webcrypto): the seeded list must verify against the key the file unlocks, and what it builds must be accepted by the mock.
  const run = async (name: MachinesSeedName, recipients: (ctx: NoticeRecipientsContextAnswer) => string[]) => {
    const routes = machinesRoutes(machinesSeed(name));
    const rig = apiOver(routes);
    const ctx = (await rig.api.get('/notice-recipients-context')) as NoticeRecipientsContextAnswer;
    const file = ((await rig.api.get('/admin-key')) as { file: string }).file;
    const key = await unlockAdminKey(file, PASSPHRASE, { extractable: false });
    let built;
    try {
      built = await buildNoticeRecipients({ adminPrivateKey: key.privateKey, adminPublicKey: ctx.adminPublicKey, adminUuid: ctx.adminMachine.uuid, current: ctx.current as never, recipients: recipients(ctx), machines: ctx.machines, registrations: ctx.recipients as never, now: NOW });
    } finally {
      key.lock();
    }
    const answer = (await rig.api.post('/notice-recipients', { signed: built.signed, documents: built.documents })) as NoticeRecipientsApplyAnswer;
    return { rig, routes, ctx, built, answer };
  };

  it.each([
    ['notices-set', 'delivered', ['delivered', 'delivered']],
    ['notices-partial', 'partial', ['delivered', 'failed']],
    ['notices-offline', 'delivered', ['delivered', 'offline']],
    ['notices-failed', 'partial', ['failed', 'failed']],
  ] as const)('%s: the held list verifies against the unlocked key, the built list and one document per peer are accepted', async (name, _status, states) => {
    const { built, ctx, answer } = await run(name, (c) => c.machines.map((m) => m.uuid));
    expect(built.failures).toEqual([]);
    expect(built.documents).toHaveLength(ctx.recipients.length);
    expect(answer.machines.map((m) => m.state)).toEqual(states);
    expect(answer.recipients.map((r) => r.name)).toEqual(['midgard2', 'thinkcentre', 'mac-m2']);
  });

  it('notices-none: the first list is signed without a held one', async () => {
    const { ctx, answer } = await run('notices-none', (c) => [c.adminMachine.uuid]);
    expect(ctx.current).toBeNull();
    expect(answer.recipients.map((r) => r.name)).toEqual(['midgard2']);
  });

  it('the new list is what the next machines list shows; a wrong passphrase never reaches the builder', async () => {
    const { rig } = await run('notices-set', (c) => [c.adminMachine.uuid]);
    const list = (await rig.api.get('/machines')) as MachinesAnswer;
    expect(list.machines.map((m) => m.receivesNotices)).toEqual(['yes', 'no', 'no']);
    const file = ((await rig.api.get('/admin-key')) as { file: string }).file;
    await expect(unlockAdminKey(file, 'another passphrase of twelve', { extractable: false })).rejects.toThrow('wrong passphrase');
  });
});
