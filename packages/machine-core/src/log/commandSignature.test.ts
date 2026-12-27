import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair } from '../keys.js';
import { checkCommandOrigin, signCommand } from './commandSignature.js';
import { makeCluster, nextValue, type Cluster } from './testCluster.js';
import type { LogCommand } from './slotValue.js';

// The command is signed by its ORIGIN machine (ordered-log.md section 4): a voter refuses a command whose origin did not sign exactly these fields.

const alice = generateSigningKeyPair();
const mallory = generateSigningKeyPair();
const resolveKey = (id: string): string | undefined => (id === 'alice' ? alice.publicKey : id === 'mallory' ? mallory.publicKey : undefined);
const base: LogCommand = { proposalId: 'alice:1', origin: 'alice', topic: 'cmd', args: { text: 'echo hi', stdin: 'body' } };

describe('checkCommandOrigin', () => {
  it('accepts a command signed by the key registered for its origin', () => {
    expect(checkCommandOrigin(signCommand(base, alice.privateKeyPkcs8), resolveKey)).toEqual({ ok: true });
  });

  it('refuses a forged origin: signed by another enrolled machine, naming cause and fix', () => {
    const r = checkCommandOrigin(signCommand(base, mallory.privateKeyPkcs8), resolveKey);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.cause).toContain('alice');
      expect(r.fix).toContain('signed by alice itself');
    }
  });

  it('refuses a tampered field (text, topic, proposalId, origin)', () => {
    const signed = signCommand(base, alice.privateKeyPkcs8);
    expect(checkCommandOrigin({ ...signed, args: { text: 'echo evil', stdin: 'body' } }, resolveKey).ok).toBe(false);
    expect(checkCommandOrigin({ ...signed, topic: 'other' }, resolveKey).ok).toBe(false);
    expect(checkCommandOrigin({ ...signed, proposalId: 'alice:2' }, resolveKey).ok).toBe(false);
    expect(checkCommandOrigin({ ...signed, origin: 'mallory' }, resolveKey).ok).toBe(false);
  });

  it('refuses an unsigned command, an unknown origin and a non-string origin, each with a fix', () => {
    const unsigned = checkCommandOrigin(base, resolveKey);
    expect(unsigned.ok === false && unsigned.cause).toMatch(/no origin signature/);
    const unknown = checkCommandOrigin(signCommand({ ...base, origin: 'ghost' }, alice.privateKeyPkcs8), resolveKey);
    expect(unknown.ok === false && unknown.cause).toContain('ghost');
    const nonString = checkCommandOrigin({ ...base, origin: 7 }, resolveKey);
    expect(nonString.ok).toBe(false);
    for (const r of [unsigned, unknown, nonString]) expect(r.ok === false && r.fix.length > 0).toBe(true);
  });

  it('refuses a garbage signature', () => {
    expect(checkCommandOrigin({ ...base, sig: 'AAAA' }, resolveKey).ok).toBe(false);
  });
});

describe('through the voters', () => {
  let cl: Cluster;
  // the check is built before the cluster exists: the key directory is read lazily
  const cluster = (): Cluster => (cl = makeCluster(3, (c) => checkCommandOrigin(c, (id) => cl.resolveKey(id))));
  const signed = async (c: Cluster, signer: string, origin: string, proposalId: string, proposer = 'm1') => {
    const v = await nextValue(c.node(proposer), c.clock.now, proposalId);
    return { ...v, command: signCommand({ proposalId, origin, topic: 'cmd', args: { text: 'x' } }, c.keys.get(signer)!.privateKeyPkcs8) };
  };

  it('a voter accepts a command signed by its origin and refuses a forged origin', async () => {
    cl = cluster();
    const ok = await cl.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 1, proposer: 'm1' }, value: await signed(cl, 'm1', 'm1', 'm1:a') });
    expect(ok.kind).toBe('accepted');
    // m3 signs a command that names m2 as origin
    const forged = await cl.node('m2').voter.handleAccept({ slot: 1, ballot: { counter: 2, proposer: 'm3' }, value: await signed(cl, 'm3', 'm2', 'm1:b') });
    expect(forged.kind === 'refuse' && forged.reason).toBe('invalid-command');
    if (forged.kind === 'refuse') {
      expect(forged.cause).toContain('m2');
    }
  });

  it('the signature survives adoption: another proposer decides the value of m1 and every voter validated it unchanged', async () => {
    cl = cluster();
    const p1 = cl.node('m1');
    const v1 = await signed(cl, 'm1', 'm1', 'm1:first');
    const prep1 = await p1.proposer.prepare(1, cl.transport('m1'), v1);
    if (prep1.kind !== 'ready') {
      throw new Error('expected ready');
    }
    // the accept reaches only m1
    await p1.proposer.accept(1, prep1.ballot, prep1.value, cl.transport('m1', ['m1']));
    const p2 = cl.node('m2');
    const own = await signed(cl, 'm2', 'm2', 'm2:second', 'm2');
    const prep2 = await p2.proposer.prepare(1, cl.transport('m2', ['m1', 'm2', 'm3']), own, { seenCounter: prep1.ballot.counter });
    if (prep2.kind !== 'ready') {
      throw new Error('expected ready');
    }
    expect(prep2.adopted).toBe(true);
    const acc = await p2.proposer.accept(1, prep2.ballot, prep2.value, cl.transport('m2'));
    expect(acc.kind).toBe('decided');
    if (acc.kind === 'decided') {
      expect(acc.certificate.ballot.proposer).toBe('m2');
      expect(acc.value.command).toEqual(v1.command);
      expect(checkCommandOrigin(acc.value.command, cl.resolveKey)).toEqual({ ok: true });
    }
  });
});
