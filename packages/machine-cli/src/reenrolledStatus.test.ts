import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyApproval, type CheckedApproval } from './approval.js';
import { readMachine, readNameSerial } from './identity.js';
import { recordRevocationSeen, revokedMachines } from './network.js';
import { cli, ok } from './testing.js';

// A machine revoked and then approved again (a registration with a higher serial than the revocation entry, rule `isRevoked`: serial <= entry.serial)
// is trusted again; `machine status` must not list it as refused. Offline: the admin registers and imports, no relay.

const yes = async () => 'y';
const HOUR = 3600;

let root: string;
let a: string;
let d: string;
let passphrase: string;
const pass = async () => passphrase;
const at = (seconds: number) => ({ ask: yes, now: () => new Date(seconds * 1000) });

async function register(name: string, nowSeconds: number, out: string): Promise<void> {
  if (!existsSync(join(root, 'd-info.json'))) {
    await ok(d, ['peer', 'info', '--out', join(root, 'd-info.json')]);
  }
  const r =await cli(a, ['admin', 'register', join(root, 'd-info.json'), '--out', out], pass, at(nowSeconds));
  if (r.code !== 0) {
    throw new Error(`register ${name} failed: ${r.err}`);
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-reenrolled-'));
  a = join(root, 'a');
  d = join(root, 'd');
  await ok(a, ['init', '--name', 'desktop']);
  await ok(d, ['init', '--name', 'dave']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(d, ['admin', 'pin', join(a, 'admin.json')]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('machine status after a re-enrollment', () => {
  it('a machine revoked, then registered again with a higher serial: informational line, not under "refused here"; --json has `reenrolled`, no `revoked`', async () => {
    const t0 = Math.floor(Date.now() / 1000) - 2 * HOUR;
    await register('dave', t0, join(root, 'first.json'));
    await ok(a, ['peer', 'import', join(root, 'first.json')]);
    const revoked = await cli(a, ['admin', 'revoke', 'dave'], pass, at(t0 + 60));
    // No admin relay token in this world: revoked here, the others that cannot be dialled are named offline (not a failure): exit 0.
    expect(revoked.code, revoked.err).toBe(0);
    // Still revoked before the new registration.
    expect((await cli(a, ['status'], undefined, at(t0 + 120))).out).toMatch(/revoked machines \(1\), refused here/);

    await register('dave', t0 + HOUR, join(root, 'second.json'));
    const imported = await cli(a, ['peer', 'import', join(root, 'second.json')], undefined, at(t0 + HOUR));
    expect(imported.code, imported.err).toBe(0);

    const r = await cli(a, ['status'], undefined, at(t0 + HOUR + 60));
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/revoked machines/);
    expect(r.out).not.toMatch(/refused here/);
    expect(r.out).toMatch(/re-enrolled machines \(1\):/);
    expect(r.out).toMatch(/dave {2}uuid [0-9a-f]{8} {2}re-enrolled \(revoked earlier at .*approved again .*\)/);
    const json = JSON.parse((await cli(a, ['status', '--json'], undefined, at(t0 + HOUR + 60))).out) as Record<string, unknown> & { reenrolled: Array<{ uuid: string; name: string; serial: number; revokedSerial: number }> };
    expect(json).not.toHaveProperty('revoked');
    expect(json.reenrolled).toHaveLength(1);
    expect(json.reenrolled[0]).toMatchObject({ uuid: readMachine(d).uuid, name: 'dave', serial: t0 + HOUR });
    expect(json.reenrolled[0]?.revokedSerial).toBeLessThan(t0 + HOUR);
  });

  it('a machine revoked and NOT registered again stays listed as refused', async () => {
    const t0 = Math.floor(Date.now() / 1000) - 2 * HOUR;
    await register('dave', t0, join(root, 'first.json'));
    await ok(a, ['peer', 'import', join(root, 'first.json')]);
    await cli(a, ['admin', 'revoke', 'dave'], pass, at(t0 + 60));
    const r = await cli(a, ['status'], undefined, at(t0 + 120));
    expect(r.out).toMatch(/revoked machines \(1\), refused here/);
    expect(r.out).not.toMatch(/re-enrolled/);
  });

  it('the re-enrolled machine itself: its own uuid in the revocation list is not shown as revoked once its registration serial is recorded', async () => {
    const t0 = Math.floor(Date.now() / 1000) - 2 * HOUR;
    await register('dave', t0, join(root, 'first.json'));
    await ok(a, ['peer', 'import', join(root, 'first.json')]);
    await cli(a, ['admin', 'revoke', 'dave'], pass, at(t0 + 60));
    // What dave received from a peer by the catch-up: the admin-signed lists.
    copyFileSync(join(a, 'revocations.json'), join(d, 'revocations.json'));
    copyFileSync(join(a, 'revocation-lists.json'), join(d, 'revocation-lists.json'));

    // Before: dave holds no serial of its own registration, so status cannot tell and says so (never "refused" as a fact, never silent).
    const unknown = await cli(d, ['status'], undefined, at(t0 + HOUR));
    expect(unknown.out).toMatch(/dave {2}uuid [0-9a-f]{8} {2}\(this machine\)/);
    expect(unknown.out).toMatch(/registration serial is not recorded here/);

    // The approval of the new registration records its serial (applyApproval).
    await register('dave', t0 + HOUR, join(root, 'second.json'));
    const body = (JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'second.json'), 'utf8')) as { registration: { body: { name: string; serial: number } } }).registration.body;
    const admin = JSON.parse(await (await import('node:fs/promises')).readFile(join(a, 'admin.json'), 'utf8')) as unknown;
    applyApproval(d, { approval: { admin, peers: [] }, selfBody: body } as unknown as CheckedApproval, t0 + HOUR);
    expect(readNameSerial(d)).toBe(t0 + HOUR);

    const r = await cli(d, ['status'], undefined, at(t0 + HOUR + 60));
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/revoked machines/);
    expect(r.out).not.toMatch(/name unknown/);
    expect(r.out).toMatch(/re-enrolled machines \(1\):/);
    expect(r.out).toMatch(/dave {2}uuid [0-9a-f]{8} {2}\(this machine\)/);
    expect(revokedMachines(d, t0 + HOUR + 60)).toEqual([]);
  });
});

describe('the warning about a peer whose revocations differed at its last handshake', () => {
  it('is accurate and actionable: says when, that the record may be stale, names `machine ping` and `machine admin resend`; no claim that it trusts a revoked machine', async () => {
    const t0 = Math.floor(Date.now() / 1000) - 2 * HOUR;
    await register('dave', t0, join(root, 'first.json'));
    await ok(a, ['peer', 'import', join(root, 'first.json')]);
    // dave announced an empty list (version 0) at its handshake, one minute ago; a holds another list.
    recordRevocationSeen(a, readMachine(d).uuid, { version: 0, digest: 'not-the-digest-of-a' }, t0 + 30);
    const r = await cli(a, ['status'], undefined, at(t0 + 90));
    const warn = r.out.split('\n').find((l) => l.includes('announced revocation version 0')) ?? '';
    expect(warn, r.out).not.toBe('');
    expect(warn).not.toMatch(/may still trust a revoked machine/);
    expect(warn).toMatch(/(60 s|1 min) ago/);
    // One cause and the command, in the same line.
    expect(warn).toContain('`machine ping dave` checks now');
    expect(warn).not.toMatch(/distribute/);
    expect(warn).toMatch(/at its last handshake/);
  });
});
