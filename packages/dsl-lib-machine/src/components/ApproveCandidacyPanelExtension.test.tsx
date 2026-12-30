import { candidacyCode, finalCode as coreFinalCode, generateSigningKeyPair, keyId, newCandidacyRandom, signRegistration as coreSignRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import type { ApproveContext, ApproveRow } from '../lib/approveFlow.js';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ApproveCandidacyPanel } from './ApproveCandidacyPanel.js';
import { recordAuditReport } from '../lib/auditReports.testUtil.js';

// The approval panel with `signOnlyWithExtension` ON (E4): no passphrase field, the state of the extension instead, the approval and the distribution built inside it.

const NOW = Math.floor(Date.now() / 1000);
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const CANDIDATE = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const PEER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };
const RANDOM = newCandidacyRandom();
const admin = generateSigningKeyPair();

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const row: ApproveRow = { id: 'cand-1', name: CANDIDATE.name, hostname: 'LAPTOP-HOST', uuid: CANDIDATE.uuid, observedIp: '203.0.113.7', identityPublicKey: CANDIDATE.identity.publicKey, random: RANDOM, code: candidacyCode(CANDIDATE.identity.publicKey, RANDOM), rebind: false, problems: [] };
const context: ApproveContext = {
  ok: true,
  adminMachine: { uuid: ADMIN_MACHINE.uuid, name: ADMIN_MACHINE.name, identityPublicKey: ADMIN_MACHINE.identity.publicKey },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  candidate: { trusted: false },
  others: [registrationOf(PEER)],
  noticeRecipients: null,
  aliases: null,
};
const DELIVERED = { uuid: PEER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };

let fake: FakeExtension;
let sent: Array<{ method: string; path: string; body?: unknown }>;
const api = (): AllowApi => ({
  async elevate() {},
  async get(path: string) {
    sent.push({ method: 'GET', path });
    if (path === `/approve-context/${CANDIDATE.uuid}`) {
      return context;
    }
    throw new Error(`unexpected GET ${path}: the key file is never read on the extension route`);
  },
  async post(path: string, body: unknown) {
    if (recordAuditReport(path, body)) {
      return { ok: true };
    }
    sent.push({ method: 'POST', path, body });
    if (path.endsWith('/approve')) {
      return { ok: true, id: 'cand-1', message: 'Candidacy cand-1 approved' };
    }
    if (path === '/approval-codes') {
      return { ok: true };
    }
    return { ok: true, subject: { uuid: CANDIDATE.uuid, name: 'laptop' }, failed: false, report: {}, text: { out: '[ok] done\n', err: '' }, machines: [DELIVERED], retry: `machine admin resend ${CANDIDATE.uuid}` };
  },
});

beforeEach(async () => {
  sent = [];
  const privateKey = await crypto.subtle.importKey('pkcs8', admin.privateKeyPkcs8 as BufferSource, 'Ed25519', false, ['sign']);
  fake = await createFakeExtensionPort({ key: { privateKey, publicKey: admin.publicKey } });
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => signerRoute.reset());

const render_ = () => render(<ApproveCandidacyPanel row={row} api={api()} onClose={vi.fn()} onProgress={vi.fn()} onRunning={vi.fn()} />);

describe('ApproveCandidacyPanel with the extension', () => {
  it('starts the extension signature by itself, with the waiting hint and Cancel enabled', async () => {
    fake.behavior.popup = 'never';
    render_();
    await screen.findByText('Waiting for your signature in the extension window...');
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(document.body.textContent).not.toMatch(/not do yet|E4|not built/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(/Nothing was signed/)).toBeInTheDocument();
    expect(sent.some((s) => s.method === 'POST')).toBe(false);
    // Once per opening: it does not start again by itself.
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.received.filter((m) => (m as { type: string }).type === 'approve-candidacy')).toHaveLength(1);
  });

  it('approves through the extension with no second click: two operations, the code of the extension is the one the page shows, nothing typed here', async () => {
    render_();
    const code = await screen.findByLabelText('Security code', {}, { timeout: 10_000 });
    expect(code.textContent).toContain(coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM));
    expect(fake.received.map((m) => (m as { type: string }).type).filter((t) => t !== 'status')).toEqual(['approve-candidacy', 'distribute']);
    const calls = sent.map((s) => `${s.method} ${s.path}`);
    expect([...calls].sort()).toEqual([`GET /approve-context/${CANDIDATE.uuid}`, 'POST /candidacies/cand-1/approve', 'POST /approve-distribute', 'POST /approval-codes'].sort());
    // The approval is posted before the documents (the relay must hold it first); the key file is never read.
    expect(calls.indexOf('POST /candidacies/cand-1/approve')).toBeLessThan(calls.indexOf('POST /approve-distribute'));
    for (const m of fake.received) expect(JSON.stringify(m)).not.toMatch(/passphrase/i);
  });

  it('an absent extension is a blocking notice with the way out, and Approve stays off', async () => {
    fake.behavior.installed = false;
    render_();
    await screen.findByText(/Machine signer extension/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve with extension' })).toBeDisabled());
  });

  it('a refusal in the extension window is said, nothing is approved, and the button is back', async () => {
    fake.behavior.popup = 'refuse';
    render_();
    expect(await screen.findByText(/Nothing was signed/)).toBeInTheDocument();
    expect(sent.some((s) => s.method === 'POST' && s.path.endsWith('/approve'))).toBe(false);
    expect(screen.getByRole('button', { name: 'Approve with extension' })).toBeEnabled();
  });
});
