import { candidacyCode, encryptAdminKey, finalCode as coreFinalCode, generateSigningKeyPair, keyId, newCandidacyRandom, signRegistration as coreSignRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import type { ApproveContext } from '../lib/approveFlow.js';
import { recordAuditReport } from '../lib/auditReports.testUtil.js';
import { AddMachinePanel } from './AddMachinePanel.js';

// "Add a machine": approving or rejecting from the page the machine that joined through the acceptance window (relay-free.md section 3.1 steps 5 and 6; decision D-add-machine-approve).
// The approval is the one of a relay candidacy (ApproveCandidacyPanel: the passphrase is asked at every approval, the signature is made in the page, real crypto here), posted to the routes of the
// window; the window closes at the first decision, so the card keeps what it shows from its own state, never from the status alone.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const CANDIDATE = { uuid: uuid(2), name: 'mac-m2', identity: generateSigningKeyPair() };
const PEER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };
const RANDOM = newCandidacyRandom();
const ID = 'Zm9vYmFyYmF6cXV4MTIzNA';
const CODE = coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM);

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const context = (): ApproveContext => ({
  ok: true,
  adminMachine: { uuid: ADMIN_MACHINE.uuid, name: ADMIN_MACHINE.name, identityPublicKey: ADMIN_MACHINE.identity.publicKey },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  candidate: { trusted: false },
  others: [registrationOf(PEER)],
  noticeRecipients: null,
  aliases: null,
});

const INFO = { id: ID, name: 'mac-m2', hostname: 'mac-m2.local', address: '192.168.1.30:50412', connected: true, status: 'pending' };
const ROW = {
  id: ID,
  name: 'mac-m2',
  hostname: 'mac-m2.local',
  observedIp: '192.168.1.30:50412',
  uuid: CANDIDATE.uuid,
  identityPublicKey: CANDIDATE.identity.publicKey,
  random: RANDOM,
  code: candidacyCode(CANDIDATE.identity.publicKey, RANDOM),
  rebind: false,
  policyMode: 'admin',
  problems: [] as string[],
  canApprove: true,
  source: 'introduction',
};
const REPORT = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true,
  subject: { uuid: CANDIDATE.uuid, name: 'mac-m2' },
  failed: false,
  report: {},
  text: { out: '[ok] Handed over to mac-m2 on its introduction connection (2 document(s), 0.1 s): it installs them when its security code is confirmed\n', err: '' },
  machines: [
    { uuid: PEER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' },
    { uuid: CANDIDATE.uuid, name: 'mac-m2', state: 'delivered', code: 'direct', reason: 'handed over on its introduction connection', next: 'nothing to do' },
  ],
  retry: `machine admin resend ${CANDIDATE.uuid}`,
  ...over,
});

interface Sent { method: string; path: string; body?: unknown }
interface Setup {
  candidates?: unknown;
  post?: Record<string, unknown>;
  /** Called with the path of a post, before it answers (a gate). */
  before?: (path: string) => Promise<void>;
}

function stubApi(o: Setup = {}): AllowApi & { sent: Sent[]; elevate: ReturnType<typeof vi.fn> } {
  const sent: Sent[] = [];
  // Like the daemon: the window closes at the first decision.
  let decided = false;
  const api = {
    sent,
    elevate: vi.fn(async () => undefined),
    async get(path: string) {
      sent.push({ method: 'GET', path });
      if (path === '/introduction') {
        return decided ? { ok: true, open: false, closedBecause: 'decided', failures: 0 } : { ok: true, open: true, expiresAt: NOW + 900, failures: 0, candidate: INFO };
      }
      if (path === '/introduction/candidates') {
        if (o.candidates instanceof Error) {
          throw o.candidates;
        }
        return o.candidates ?? { candidates: [ROW], count: 1 };
      }
      if (path === '/admin-key') {
        return { ok: true, file: keyFile };
      }
      if (path === `/approve-context/${CANDIDATE.uuid}`) {
        return context();
      }
      throw new Error(`no stub for GET ${path}`);
    },
    async post(path: string, body: unknown) {
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      await o.before?.(path);
      const answer = o.post?.[path];
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer !== undefined) {
        if (path.endsWith('/approve') || path.endsWith('/reject')) {
          decided = true;
        }
        return answer;
      }
      if (path.endsWith('/approve')) {
        decided = true;
        return { ok: true, id: ID, message: 'mac-m2 approved: it finishes on the new machine once the security codes are compared' };
      }
      if (path.endsWith('/reject')) {
        decided = true;
        return { ok: true, id: ID, message: 'mac-m2 rejected: the candidate is told now, and the window is closed' };
      }
      if (path === '/approval-codes') {
        return { ok: true };
      }
      if (path === '/approve-distribute') {
        return REPORT();
      }
      throw new Error(`no stub for POST ${path}`);
    },
  };
  return api as never;
}

afterEach(() => {
  vi.restoreAllMocks();
});

const mount = (api: AllowApi) => render(<AddMachinePanel api={api} pollMs={20} />);
const joined = async (): Promise<HTMLElement> => screen.findByRole('region', { name: 'mac-m2 joined' });

describe('Add a machine: the machine that joined, before the decision', () => {
  it('shows who joined with Approve and Reject, and says the security code appears after the signature, on both machines (it is not comparable before: the new machine learns the admin key from the approval)', async () => {
    mount(stubApi());
    const card = await joined();
    expect(await within(card).findByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(await within(card).findByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(card.textContent).toMatch(/After you sign, a security code appears here and on mac-m2/);
    // The old sentence promised a code to compare before approving: it cannot exist before the signature.
    expect(card.textContent).not.toMatch(/compare it with the one shown on the new machine before you approve/);
    expect(card.textContent).not.toMatch(/terminal command|machine admin approve/);
  });

  it('reads the row of the candidate ONCE, not at every poll of the window', async () => {
    const api = stubApi();
    mount(api);
    await joined();
    await new Promise((r) => setTimeout(r, 120));
    expect(api.sent.filter((s) => s.path === '/introduction/candidates')).toHaveLength(1);
    expect(api.sent.filter((s) => s.path === '/introduction').length).toBeGreaterThan(2);
  });

  it('a candidate with a problem says it in words, offers no Approve, and Reject stays', async () => {
    mount(stubApi({ candidates: { candidates: [{ ...ROW, uuid: undefined, problems: ['the candidacy carries no uuid (sent by an older `machine join`)'], canApprove: false }], count: 1 } }));
    const card = await joined();
    expect(await within(card).findByText(/carries no uuid/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(await within(card).findByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it('a row that cannot be read says why and what to do, and offers no Approve (it never guesses); Reject stays', async () => {
    mount(stubApi({ candidates: new Error('the daemon is older than this module, update it with `machine cli update`') }));
    const card = await joined();
    expect(await within(card).findByText(/older than this module/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(await within(card).findByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it('a window that no longer lists the machine (the row is gone) says so, with the fix', async () => {
    mount(stubApi({ candidates: { candidates: [], count: 0 } }));
    const card = await joined();
    expect(await within(card).findByText(/no longer lists/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('Add a machine: Approve', () => {
  it('opens the approval of the relay candidacies (a region named after the machine, the passphrase field), after the app-core PIN, and the window poll does not reset it', async () => {
    const api = stubApi();
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    expect(await screen.findByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Approval of mac-m2' })).toBeInTheDocument();
    expect(api.elevate).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 100));
    expect(api.sent.filter((s) => s.path === `/approve-context/${CANDIDATE.uuid}`)).toHaveLength(1);
    // Nothing is posted before the passphrase is typed.
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('signs in the page, hands the approval to the window THEN the documents with the id of the machine, shows the code of the CLI, and the card says the window is closed (it closes at the first decision)', async () => {
    const api = stubApi();
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    expect(await screen.findByLabelText('Security code', {}, { timeout: 20_000 })).toHaveTextContent(CODE);
    expect(api.sent.filter((s) => s.method === 'POST').map((s) => s.path)).toEqual([`/introduction/candidates/${ID}/approve`, '/approval-codes', '/approve-distribute']);
    const distribute = api.sent.find((s) => s.path === '/approve-distribute')?.body;
    if (!isRecord(distribute)) {
      throw new Error('/approve-distribute was not posted with a JSON object body');
    }
    expect(distribute['introductionId']).toBe(ID);
    // Never the relay route, never a passphrase on the wire.
    expect(api.sent.some((s) => s.path.startsWith('/candidacies'))).toBe(false);
    expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
    expect(document.body.innerHTML).not.toContain(PASSPHRASE);
    expect(screen.getByRole('region', { name: 'Approval of mac-m2' })).toBeInTheDocument();
    // The status now says closed (decided): the result stays, the card says why the window is closed.
    expect(await screen.findByText(/The window closed after the decision/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'mac-m2 joined' })).toBeNull();
  }, 60_000);

  it('after the result is closed the card still says that mac-m2 was approved and what happens next', async () => {
    mount(stubApi());
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByText(/mac-m2 was approved/)).toBeInTheDocument();
    expect(screen.getByText(/once its security code is confirmed there/)).toBeInTheDocument();
  }, 60_000);

  it('a failed delivery to the new machine is shown in the result with Retry delivery and the exact command (the approval stands)', async () => {
    const failed = REPORT({
      failed: true,
      text: { out: '', err: '[error] mac-m2: its introduction connection ended\n[warn] the approval stands: nothing was undone. Run `machine admin resend ' + CANDIDATE.uuid + '` to send what is missing' },
      machines: [{ uuid: CANDIDATE.uuid, name: 'mac-m2', state: 'failed', code: 'unreachable', reason: 'its introduction connection ended', cause: 'no longer connected', next: `Run \`machine admin resend ${CANDIDATE.uuid}\`` }],
    });
    mount(stubApi({ post: { '/approve-distribute': failed } }));
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    // The region is re-read at every try: the one found first is the signing step, replaced by the result.
    await waitFor(() => expect(screen.getByRole('region', { name: 'Approval of mac-m2' }).textContent).toMatch(/no longer connected/), { timeout: 20_000 });
    const region = screen.getByRole('region', { name: 'Approval of mac-m2' });
    expect(within(region).getByRole('button', { name: 'Retry delivery' })).toBeEnabled();
    // The exact command is in the details of the result.
    await userEvent.click(within(region).getByText('Details'));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Approval of mac-m2' }).textContent).toContain(`machine admin resend ${CANDIDATE.uuid}`));
  }, 60_000);

  it('a refusal of the window when the approval is handed over (the machine is gone) is shown in the panel with its cause and fix; nothing is said to be approved, the panel can sign again', async () => {
    const refused = new Error('"mac-m2" is no longer connected (its connection ended): nothing was sent. The candidate was NOT approved; its registration was already added to the peers of this machine (harmless). Ask it to run `machine join --via <address>` again');
    const api = stubApi({ post: { [`/introduction/candidates/${ID}/approve`]: refused } });
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    expect(await screen.findByText(/no longer connected/, {}, { timeout: 20_000 })).toBeInTheDocument();
    // The explanation (nothing was approved, what was added) is folded in Details; the cause and the fix are visible.
    await userEvent.click(screen.getByRole('button', { name: /Details/ }));
    expect(screen.getByText(/NOT approved/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Security code')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign and approve' })).toBeEnabled();
    expect(screen.queryByText(/mac-m2 was approved/)).toBeNull();
  }, 60_000);

  it('a long refusal shows its cause and its fix, the rest is behind Details; no backtick is shown', async () => {
    const refused = new Error(
      '"mac-m2" is no longer connected (its connection ended): nothing was sent, the window stays open. Ask it to run `machine join --via <address>` again with the same PIN, then approve again. The candidate was NOT approved; its registration was already added to the peers of this machine (harmless). Reload the page to see the state of the window.',
    );
    const api = stubApi({ post: { [`/introduction/candidates/${ID}/approve`]: refused } });
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    const alert = await screen.findByRole('alert', {}, { timeout: 20_000 });
    expect(alert).toHaveTextContent('no longer connected');
    expect(alert).not.toHaveTextContent('Show more');
    // The fix stays visible, in monospace, with the command.
    expect(screen.getByText('machine join --via <address>')).toBeVisible();
    expect(screen.getByText(/Ask it to run/)).toBeVisible();
    // The rest is folded.
    const details = screen.getByRole('button', { name: /Details/ });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(details);
    expect(screen.getByText(/The candidate was NOT approved/)).toBeVisible();
    expect(document.body.textContent).not.toContain('`');
  }, 60_000);

  it('while the approval runs the window cannot be opened again (it would drop the machine whose documents are being sent)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mount(stubApi({ before: async (path) => (path === '/approve-distribute' ? gate : undefined) }));
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Approve' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    // The decision went through: the window is closed, the documents are still being sent.
    expect(await screen.findByRole('status', { name: 'Sending the documents...' }, { timeout: 20_000 })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Open a new window' })).toBeDisabled();
    release();
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open a new window' })).toBeEnabled());
  }, 60_000);
});

describe('Add a machine: Reject', () => {
  it('names the machine and what it means before anything is sent; Cancel sends nothing', async () => {
    const api = stubApi();
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Reject' }));
    const confirm = await screen.findByRole('region', { name: 'Reject mac-m2?' });
    expect(confirm.textContent).toMatch(/mac-m2 is refused/);
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Reject mac-m2?' })).toBeNull();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('asks the app-core PIN, posts the rejection (no signature, no passphrase), says it in words and that the window is closed', async () => {
    const api = stubApi();
    mount(api);
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Reject' }));
    await userEvent.click(within(await screen.findByRole('region', { name: 'Reject mac-m2?' })).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('mac-m2 rejected: the candidate is told now, and the window is closed')).toBeInTheDocument();
    expect(api.elevate).toHaveBeenCalled();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([{ method: 'POST', path: `/introduction/candidates/${ID}/reject`, body: { name: 'mac-m2' } }]);
    expect(await screen.findByRole('button', { name: 'Open a new window' })).toBeEnabled();
    expect(screen.queryByRole('region', { name: 'mac-m2 joined' })).toBeNull();
  });

  it('a refusal is shown with its cause, and the machine stays to decide again', async () => {
    mount(stubApi({ post: { [`/introduction/candidates/${ID}/reject`]: new Error('this candidate was already answered') } }));
    await userEvent.click(await within(await joined()).findByRole('button', { name: 'Reject' }));
    await userEvent.click(within(await screen.findByRole('region', { name: 'Reject mac-m2?' })).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText(/Could not reject mac-m2: this candidate was already answered/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'mac-m2 joined' })).toBeInTheDocument();
  });
});
