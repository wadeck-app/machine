import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signPolicy, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { runAllow } from './adminAllow.js';
import { staleBaseNext } from './directDelivery.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { noCopyNotice, pendingNotice, policyPendingFile, policyRecordFile, readPendingPolicy, readPolicyRecord, recordInstalled, takeRecordNotices } from './policyRecord.js';
import { FileAuditLog } from './stores.js';
import { provision, targetHoldingCache } from './testing.js';

// MACH-174, work package 1 (policy-read-from-target.md): a policy signed here is PENDING until the target acknowledges it; only an acknowledged (or locally installed)
// policy is the cache, the base of the next edit. Fakes only: no relay, no daemon (the machines are folders in a temp dir, the delivery is a stub).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const now = (): number => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let passphrase: string;
let uuid: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policyrecord-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, []);
  uuid = readMachine(b).uuid;
  takeRecordNotices();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const report = (over: Partial<DistributionReport>): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...over });
const acknowledged = (): DistributionReport => report({ direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 5 }] });
const handedOver = (): DistributionReport => report({ direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 5, handedOver: true }] });
const queued = (): DistributionReport => report({ delivered: 1, fallbacks: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', code: 'unreachable', cause: 'connect timed out', ms: 5 }] });
const offline = (): DistributionReport => report({ offline: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', cause: 'connect timed out' }] });
const refused = (message: string): DistributionReport => report({ failures: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', id: undefined, message }] });

interface Said {
  said: string[];
  events: string[];
}

async function allow(command: string, delivery: () => DistributionReport | Promise<DistributionReport>, say: Said = { said: [], events: [] }) {
  const result = await runAllow(a, {
    reference: 'laptop',
    mode: 'allow',
    command,
    shell: SHELL,
    prompt: async () => (say.events.push('prompt'), passphrase),
    ask: async () => 'y',
    say: (t) => void (say.events.push('say'), say.said.push(t)),
    warn: (t) => void say.said.push(t),
    now,
    audit: async () => undefined,
    distribute: async () => (say.events.push('distribute'), delivery()),
    withSession: targetHoldingCache(a, uuid).runner,
  });
  return { result, ...say };
}

const cache = (): SignedPolicy | undefined => readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey);
const pending = (): SignedPolicy | undefined => readPendingPolicy(a, uuid, readAdminPin(a).adminPublicKey);
const versionOf = (r: { result: object }): number => (r.result as { version: number }).version;

describe('a signed policy is pending until the target acknowledges it', () => {
  it('a signed policy that the target refused leaves the cache untouched (pending only)', async () => {
    const r = await allow('echo one', () => refused('laptop refused the document (install-refused): policy refused (stale-base): policy changed, reload: this machine is at version 50, the document was edited from version 1'));
    expect(r.result).toMatchObject({ kind: 'signed', version: 2, failed: true });
    expect(cache()?.body.version).toBe(1);
    expect(pending()?.body.version).toBe(2);
  });

  it('a queued (inbox) policy is pending, not a base: the next edit is built on the cache', async () => {
    await allow('echo one', queued);
    expect([cache()?.body.version, pending()?.body.version]).toEqual([1, 2]);
    const next = await allow('echo two', acknowledged);
    // Built on 1, not on the queued 2: the same version number again, the pending one is replaced and cleared.
    expect(versionOf(next)).toBe(2);
    expect(cache()?.body.version).toBe(2);
    expect(pending()).toBeUndefined();
  });

  it('a hand-over (installs after a code is confirmed over there) and an offline target stay pending', async () => {
    await allow('echo one', handedOver);
    expect([cache()?.body.version, pending()?.body.version]).toEqual([1, 2]);
    await allow('echo two', offline);
    expect([cache()?.body.version, pending()?.body.version]).toEqual([1, 2]);
  });

  it('a delivered allow moves the cache to the delivered version: the next allow is version +1 again, and "already allowed" reads the new cache', async () => {
    expect(versionOf(await allow('echo one', acknowledged))).toBe(2);
    expect(cache()?.body.version).toBe(2);
    expect(versionOf(await allow('echo two', acknowledged))).toBe(3);
    const again = await allow('echo one', acknowledged);
    expect(again.result).toEqual({ kind: 'unchanged', reason: 'already-allowed' });
  });

  it('an allow that was only queued is NOT "already allowed": the same command is signed again on the cache', async () => {
    await allow('echo one', queued);
    const again = await allow('echo one', acknowledged);
    expect(again.result).toMatchObject({ kind: 'signed', version: 2 });
  });

  it('three sequential allows on one target (one delayed, one with a refusal): the versions chain, the refusal leaves a next step', async () => {
    const v: number[] = [];
    v.push(versionOf(await allow('echo one', acknowledged)));
    // Delayed delivery: signed, not acknowledged, pending v3.
    v.push(versionOf(await allow('echo two', offline)));
    // The next one is built on the cache (2), so it is v3 again, never v4.
    v.push(versionOf(await allow('echo three', acknowledged)));
    expect(v).toEqual([2, 3, 3]);
    expect(cache()?.body.version).toBe(3);
    expect(cache()?.body.defaults.map((e) => (e as { command?: string }).command)).toEqual(['echo one', 'echo three']);
  });

  it('two edits built on the same base: the second is refused stale-base, no fake version is recorded, and re-running builds on the new cache', async () => {
    // Session A reads the base (cache v1), then session B delivers v2 while A is in flight, then the target refuses A's document.
    const sessionA = await allow('echo A', async () => {
      const b2 = await allow('echo B', acknowledged);
      expect(versionOf(b2)).toBe(2);
      return refused('laptop refused the document (install-refused): policy refused (stale-base): policy changed, reload: this machine is at version 2, the document was edited from version 1');
    });
    expect(sessionA.result).toMatchObject({ kind: 'signed', version: 2, failed: true });
    // The cache is what the target acknowledged (B), not A's refused document.
    expect(cache()?.body.defaults.map((e) => (e as { command?: string }).command)).toEqual(['echo B']);
    expect(cache()?.body.version).toBe(2);
    const rerun = await allow('echo A', acknowledged);
    expect(versionOf(rerun)).toBe(3);
    expect(cache()?.body.defaults.map((e) => (e as { command?: string }).command)).toEqual(['echo B', 'echo A']);
  });

  it('a late acknowledgement of an older document never replaces a newer cache', async () => {
    await allow('echo one', acknowledged);
    const newer = cache() as SignedPolicy;
    const older = { ...newer, body: { ...newer.body, version: 1 } } as SignedPolicy;
    recordInstalled(a, older);
    expect(cache()?.body.version).toBe(2);
  });
});

describe('the pending policy is said before the passphrase (open question 3, interim: warn)', () => {
  it('open question 3, interim: a pending policy is warned about, with its version, "not in force" and what the new edit does; the edit is not blocked', async () => {
    await allow('echo one', queued);
    const r = await allow('echo two', acknowledged);
    const text = r.said.join('');
    expect(text).toContain('[warn] a signed policy v2 for laptop is pending delivery: it is NOT in force');
    expect(text).toContain('built on version 1');
    expect(text).toContain('the pending one becomes obsolete');
    expect(text.indexOf('pending delivery')).toBeLessThan(text.indexOf('Signing...'));
    expect(r.result.kind).toBe('signed');
  });

  it('pendingNotice names the cause and the command that sends it, and says nothing without a pending policy', async () => {
    expect(pendingNotice(a, uuid, 'laptop', readAdminPin(a).adminPublicKey, cache())).toBeUndefined();
    await allow('echo one', offline);
    const line = pendingNotice(a, uuid, 'laptop', readAdminPin(a).adminPublicKey, cache()) as string;
    expect(line).toContain(`machine admin resend --policy ${policyPendingFile(a, uuid)}`);
  });
});

describe('no copy of the policy of the target: said before the passphrase, built on version 0, never refused', () => {
  it('says it in one plain sentence BEFORE the passphrase and still signs on version 0', async () => {
    renameSync(policyRecordFile(a, uuid), join(root, 'moved.json'));
    rmSync(join(a, 'policies', `${uuid}.confirmed.json`));
    const r = await allow('echo one', acknowledged);
    // The target is READ: it holds nothing, said in plain words (the "no copy held here" sentence is for a target that was not read: see editBase.test.ts).
    expect(r.said.join('')).toContain('laptop has no policy yet (version 0): this change builds from nothing.');
    expect(noCopyNotice('laptop')).toBe("This machine holds no copy of laptop's current policy: building on version 0 (empty). If laptop already has a policy it will refuse this change and tell its version.");
    expect(r.events.indexOf('prompt')).toBeGreaterThan(-1);
    expect(r.said.join('').indexOf('builds from nothing')).toBeLessThan(r.said.join('').indexOf('Signing...'));
    expect(r.result).toMatchObject({ kind: 'signed', version: 1 });
  });

  it('a stale-base refusal carries the target version and the next step in place', () => {
    const text = 'policy refused (stale-base): policy changed, reload: this machine is at version 55, the document was edited from version 0';
    expect(staleBaseNext('mac-m2', text)).toContain('mac-m2 is at version 55, this machine built on 0: the policy of mac-m2 moved after it was last read here: run `machine admin policy refresh mac-m2` and sign again');
    expect(staleBaseNext('mac-m2', 'policy refused (rollback): x')).toBe('');
  });
});

describe('a record written by the old code (signed, never confirmed)', () => {
  async function legacy(version: number, delivery: string | undefined): Promise<void> {
    // The old code wrote `<uuid>.json` when the policy was SIGNED, whatever happened to the delivery.
    const pin = readAdminPin(a);
    const body: PolicyBody = { v: 1, target: uuid, version, baseVersion: version - 1, adminKeyId: pin.adminKeyId, issuedAt: now(), notBefore: now() - 60, notAfter: now() + 86_400, defaults: [], peers: {} };
    const pair = await unlockAdminKey(a, async () => passphrase);
    const signed = signPolicy(body, pair.privateKeyPkcs8);
    rmSync(join(a, 'policies', `${uuid}.confirmed.json`), { force: true });
    rmSync(policyPendingFile(a, uuid), { force: true });
    writeFileSync(policyRecordFile(a, uuid), `${JSON.stringify(signed, null, 2)}\n`);
    // A REAL chained line ({ seq, prev, entry, hash }), as the audit log writes it.
    rmSync(join(a, 'audit.log'), { force: true });
    if (delivery !== undefined) {
      new FileAuditLog(join(a, 'audit.log'), { onNotice: () => undefined }).write({ ts: '2026-12-23T10:00:00.000Z', event: 'admin-policy-signed', via: 'cli', target: uuid, targetName: 'laptop', version, baseVersion: version - 1, added: 1, removed: 0, delivery });
    } else {
      rmSync(join(a, 'audit.log'), { force: true });
    }
  }
  const pk = (): string => readAdminPin(a).adminPublicKey;

  it.each(['failed', 'inbox', 'offline', 'handed-over'])('delivery "%s" in the audit log: moved to pending (not deleted), no longer the base, said once', async (delivery) => {
    await legacy(4, delivery);
    expect(readPolicyRecord(a, uuid, pk())).toBeUndefined();
    expect(existsSync(policyRecordFile(a, uuid))).toBe(false);
    expect(readPendingPolicy(a, uuid, pk())?.body.version).toBe(4);
    const notices = takeRecordNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('policy v4');
    expect(notices[0]).toContain('moved, not deleted');
    // Once: the second read has nothing to move and nothing to say.
    expect(readPolicyRecord(a, uuid, pk())).toBeUndefined();
    expect(takeRecordNotices()).toEqual([]);
  });

  it.each(['acknowledged', 'installed'])('delivery "%s" in the audit log: the record stays valid as the cache, silently', async (delivery) => {
    await legacy(4, delivery);
    expect(readPolicyRecord(a, uuid, pk())?.body.version).toBe(4);
    expect(takeRecordNotices()).toEqual([]);
    expect(readPendingPolicy(a, uuid, pk())).toBeUndefined();
  });

  it('no line in the audit log for that version (unknown): treated as pending, and said', async () => {
    await legacy(4, undefined);
    expect(readPolicyRecord(a, uuid, pk())).toBeUndefined();
    expect(takeRecordNotices()[0]).toContain('no audit log');
  });

  it('with a newer pending policy already there, the legacy record is archived (never deleted)', async () => {
    await legacy(4, 'failed');
    writeFileSync(policyPendingFile(a, uuid), '{}');
    // An unreadable pending file is not touched: the legacy record goes to an archive name.
    expect(readPolicyRecord(a, uuid, pk())).toBeUndefined();
    expect(existsSync(join(a, 'policies', `${uuid}.archived-v4.json`))).toBe(true);
    expect(readFileSync(policyPendingFile(a, uuid), 'utf8')).toBe('{}');
  });

  it('a damaged cache says the truth: it is only a copy, move it aside, never "delete it, the next policy is built from nothing"', () => {
    writeFileSync(policyRecordFile(a, uuid), 'not json');
    let message = '';
    try {
      readPolicyRecord(a, uuid, pk());
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('only a copy of what the target holds');
    expect(message).toContain('machine admin policy refresh <machine>');
    expect(message).not.toContain('delete it, the next policy');
  });
});
