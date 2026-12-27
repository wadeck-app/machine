import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOTICE_RECIPIENTS_SUBJECT_UUID as CORE_SUBJECT, verifyNoticeRecipients } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { machinesRoutes } from '../../commons/machinesMock.js';
import { machinesSeed, type MachinesSeedName } from '../../commons/machinesSeeds.js';
import { NOTICE_RECIPIENTS_SUBJECT_UUID, type NoticeRecipientsApplyAnswer, type NoticeRecipientsContextAnswer } from '../../commons/noticeRecipientsState.js';
import type { MachinesAnswer } from '../../commons/machinesState.js';
import { MODULE_PREFIX, type MockResponse, type MockRoutes } from '../../commons/mockRoutes.js';
import type { ErrorBody } from '../../commons/routeContracts.js';
import { expectNoRealData } from './privacyScan.testUtil.js';
import { ALLOWED_SCENARIO_KEY_STRINGS, KEYS, buildMachinesNotices } from './seedBuilders.testUtil.js';

// The list of notice recipients on the Machines page, on mock data: the two routes of the pure state machine (src/commons/noticeRecipientsState.ts), the refusals of the daemon
// in its words, the delivery each scenario plans and the retry. The page's own signing code runs on these routes in scenarioSigning.test.ts.

const ADMIN = '11111111-1111-4111-8111-111111111111';
const THINK = '22222222-2222-4222-8222-222222222222';
const MAC = '33333333-3333-4333-8333-333333333333';
const full = (key: string): string => `${key.split(' ')[0]} ${MODULE_PREFIX}${key.slice(key.indexOf(' ') + 1)}`;
const make = (name: MachinesSeedName): MockRoutes => machinesRoutes(machinesSeed(name));
const call = (routes: MockRoutes, key: string, body?: unknown): MockResponse => {
  const handler = routes[full(key)];
  expect(handler, `the scenario answers no route ${key}`).toBeDefined();
  return (handler as NonNullable<typeof handler>)({ params: {}, body });
};
const context = (routes: MockRoutes): NoticeRecipientsContextAnswer => call(routes, 'GET /notice-recipients-context').body as NoticeRecipientsContextAnswer;
const machinesList = (routes: MockRoutes): MachinesAnswer => call(routes, 'GET /machines').body as MachinesAnswer;
const kind = (out: MockResponse): [number, string] => [out.status ?? 200, (out.body as ErrorBody).kind];

/** The body the page posts for `recipients`, with a document per peer the mock expects (the signature is not checked by a mock). */
const bodyFor = (routes: MockRoutes, recipients: string[], over: { serial?: number; documents?: Array<Record<string, unknown>> } = {}) => {
  const ctx = context(routes);
  const serial = over.serial ?? (ctx.current?.body.serial ?? 0) + 1;
  const documents = over.documents ?? ctx.recipients.map((r) => ({ body: { v: 2, kind: 'notice-recipients', to: r.body.uuid }, signature: 'MOCK-UNSIGNED-NOT-A-SIGNATURE' }));
  return { signed: { body: { v: 1, adminKeyId: 'k'.repeat(32), serial, issuedAt: 1, recipients: [...recipients].sort() }, signature: 'MOCK-UNSIGNED-NOT-A-SIGNATURE' }, documents };
};

describe('GET /notice-recipients-context', () => {
  it('notices-set: the signed list held (verifiable with the scenario key), the machines (this one first), the registrations of the peers, the maximum', () => {
    const body = context(make('notices-set'));
    expect(body.ok).toBe(true);
    expect(verifyNoticeRecipients(body.current as never, { adminPublicKey: KEYS.admin.publicKey })).toMatchObject({ ok: true });
    expect(body.current?.body.recipients).toEqual([ADMIN, THINK]);
    expect(body.machines.map((m) => m.name)).toEqual(['midgard2', 'thinkcentre', 'mac-m2']);
    expect(body.recipients.map((r) => r.body.name)).toEqual(['thinkcentre', 'mac-m2']);
    expect(body.adminMachine).toMatchObject({ uuid: ADMIN, name: 'midgard2' });
    expect(body.max).toBe(8);
  });

  it('notices-none: no list was ever signed, current is null', () => {
    expect(context(make('notices-none')).current).toBeNull();
  });

  it('notices-only-this-machine: nobody to tell, only this machine to choose', () => {
    const body = context(make('notices-only-this-machine'));
    expect(body.machines.map((m) => m.name)).toEqual(['midgard2']);
    expect(body.recipients).toEqual([]);
  });
});

describe('GET /machines follows the list', () => {
  it('notices-set: this machine and thinkcentre receive, mac-m2 does not, the sentence names them with the serial', () => {
    const out = machinesList(make('notices-set'));
    expect(out.machines.map((m) => [m.name, m.receivesNotices])).toEqual([['midgard2', 'yes'], ['thinkcentre', 'yes'], ['mac-m2', 'no']]);
    expect(out.noticesText).toMatch(/^Request notices go to midgard2, thinkcentre \(list serial \d+\)\.$/);
  });

  it('notices-none: nobody receives, no sentence, a note that names the command', () => {
    const out = machinesList(make('notices-none'));
    expect(out.machines.map((m) => m.receivesNotices)).toEqual(['no', 'no', 'no']);
    expect(out.noticesText).toBe('');
    expect(out.noticesNote).toContain('machine admin notify-to');
  });

  it('a scenario without the field keeps the flags of its peers (the other scenarios are unchanged)', () => {
    expect(machinesList(make('two-trusted-peers')).noticesText).toBe('Request notices go to midgard2, thinkcentre (list serial 1).');
  });
});

describe('POST /notice-recipients', () => {
  it('keeps the new list: the next context and the machines list hold it; the same list again is refused as stale (the serial must grow)', () => {
    const routes = make('notices-set');
    const body = bodyFor(routes, [ADMIN, THINK, MAC]);
    const out = call(routes, 'POST /notice-recipients', body);
    expect(out.status).toBe(200);
    const answer = out.body as NoticeRecipientsApplyAnswer;
    expect([answer.ok, answer.changed, answer.serial, answer.recipients.map((r) => r.name)]).toEqual([true, true, body.signed.body.serial, ['midgard2', 'thinkcentre', 'mac-m2']]);
    expect(answer.retry).toBe('machine admin notify-to midgard2 thinkcentre mac-m2');
    expect(context(routes).current?.body.recipients).toEqual([ADMIN, THINK, MAC]);
    expect(machinesList(routes).machines.map((m) => m.receivesNotices)).toEqual(['yes', 'yes', 'yes']);
    const again = call(routes, 'POST /notice-recipients', body);
    expect(kind(again)).toEqual([409, 'stale-notice-recipients']);
    expect((again.body as ErrorBody).error).toMatch(/Nothing was installed.*Reload the page/);
  });

  it('refuses in the words of the daemon, and nothing changes', () => {
    const routes = make('notices-set');
    const extra = call(routes, 'POST /notice-recipients', { ...bodyFor(routes, [ADMIN]), passphrase: 'x' });
    expect(kind(extra)).toEqual([400, 'bad_request']);
    expect((extra.body as ErrorBody).error).toContain('expected exactly');
    expect(kind(call(routes, 'POST /notice-recipients', { signed: 'x', documents: [] }))).toEqual([400, 'bad_request']);
    expect(kind(call(routes, 'POST /notice-recipients', { signed: { body: {}, signature: 'x' }, documents: 'x' }))).toEqual([400, 'bad_request']);
    const stranger = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN, '44444444-4444-4444-8444-444444444444']));
    expect(kind(stranger)).toEqual([422, 'bad-notice-recipients']);
    expect((stranger.body as ErrorBody).error).toMatch(/not this machine or a trusted peer.*Nothing was installed/);
    const many = call(routes, 'POST /notice-recipients', bodyFor(routes, Array.from({ length: 9 }, (_, i) => `${i}${i}${i}${i}${i}${i}${i}${i}-0000-4000-8000-000000000000`)));
    expect(kind(many)).toEqual([422, 'bad-notice-recipients']);
    const doc = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN], { documents: [{ body: { kind: 'notice-recipients', to: ADMIN }, signature: 'x' }] }));
    expect(kind(doc)).toEqual([422, 'bad-document']);
    const dup = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN], { documents: [{ body: { kind: 'notice-recipients', to: THINK }, signature: 'x' }, { body: { kind: 'notice-recipients', to: THINK }, signature: 'x' }] }));
    expect(kind(dup)).toEqual([422, 'bad-document']);
    expect(context(routes).current?.body.recipients).toEqual([ADMIN, THINK]);
  });

  it('an empty list is a list (information only): nobody receives', () => {
    const routes = make('notices-set');
    expect(call(routes, 'POST /notice-recipients', bodyFor(routes, [])).status).toBe(200);
    expect(machinesList(routes).noticesText).toContain('nobody');
  });

  it('notices-none: the first list is accepted whatever the serial', () => {
    const routes = make('notices-none');
    expect(call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN], { serial: 1 })).status).toBe(200);
    expect(context(routes).current?.body.recipients).toEqual([ADMIN]);
  });

  it('notices-only-this-machine: nobody to tell, a list with no document is delivered to nobody', () => {
    const routes = make('notices-only-this-machine');
    const out = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN])).body as NoticeRecipientsApplyAnswer;
    expect([out.failed, out.machines]).toEqual([false, []]);
  });

  it('notices-set: both peers take the list directly', () => {
    const routes = make('notices-set');
    const out = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN, MAC])).body as NoticeRecipientsApplyAnswer;
    expect(out.machines.map((m) => [m.name, m.state])).toEqual([['thinkcentre', 'delivered'], ['mac-m2', 'delivered']]);
  });

  it('notices-partial: thinkcentre took the list, mac-m2 failed; the retry (under the reserved subject uuid) delivers it, once', () => {
    const routes = make('notices-partial');
    const out = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN, MAC])).body as NoticeRecipientsApplyAnswer;
    expect([out.failed, out.machines.map((m) => [m.name, m.state])]).toEqual([true, [['thinkcentre', 'delivered'], ['mac-m2', 'failed']]]);
    expect(out.text.err).toContain('machine admin notify-to midgard2 mac-m2');
    const retry = call(routes, 'POST /delivery-retry', { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID });
    expect([retry.status, (retry.body as { failed: boolean }).failed]).toEqual([200, false]);
    expect(kind(call(routes, 'POST /delivery-retry', { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID }))).toEqual([409, 'nothing-retained']);
  });

  it('notices-offline: thinkcentre took the list, mac-m2 cannot be reached (offline, not failed); the retry delivers it, once', () => {
    const routes = make('notices-offline');
    const out = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN, MAC])).body as NoticeRecipientsApplyAnswer;
    expect([out.failed, out.machines.map((m) => [m.name, m.state])]).toEqual([false, [['thinkcentre', 'delivered'], ['mac-m2', 'offline']]]);
    expect(out.text.err).toContain('machine admin notify-to midgard2 mac-m2');
    const retry = call(routes, 'POST /delivery-retry', { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID });
    expect([retry.status, (retry.body as { failed: boolean }).failed]).toEqual([200, false]);
    expect(kind(call(routes, 'POST /delivery-retry', { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID }))).toEqual([409, 'nothing-retained']);
  });

  it('notices-failed: the relay refuses every document; the list stands (it is installed here) and the retry command is named', () => {
    const routes = make('notices-failed');
    const out = call(routes, 'POST /notice-recipients', bodyFor(routes, [ADMIN])).body as NoticeRecipientsApplyAnswer;
    expect([out.failed, out.machines.map((m) => m.state)]).toEqual([true, ['failed', 'failed']]);
    expect(out.text.err).toContain('machine admin notify-to midgard2');
    expect(context(routes).current?.body.recipients).toEqual([ADMIN]);
  });
});

describe('the seeded notice lists', () => {
  const path = fileURLToPath(new URL('../../commons/scenarioSeeds/machines-notices.json', import.meta.url));

  it('hold no real data, and no key-like string but the signatures of the scenario key', () => {
    const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    expectNoRealData(text);
    const signatures = Object.values(JSON.parse(text) as Record<string, { signature: string }>).map((l) => l.signature);
    const allowed = new Set<string>([...signatures, ...ALLOWED_SCENARIO_KEY_STRINGS]);
    for (const token of text.match(/[A-Za-z0-9_-]{40,}/g) ?? []) expect(allowed.has(token), `unexpected key-like string ${token.slice(0, 12)}...`).toBe(true);
  });

  it('machines-notices.json is what the builder signs (rewrite it with WRITE_SEEDS=1 npm test --workspace=packages/app-module-machine -- noticeRecipientsMock)', () => {
    const built = `${JSON.stringify(buildMachinesNotices(), null, 2)}\n`;
    if (process.env['WRITE_SEEDS'] === '1') {
      writeFileSync(path, built);
    }
    expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')).toBe(built);
  });
});

describe('the reserved subject uuid of the notice recipients', () => {
  it('is the one of machine-core: the mock keeps the retry under the key the page uses', () => {
    expect(NOTICE_RECIPIENTS_SUBJECT_UUID).toBe(CORE_SUBJECT);
  });
});
