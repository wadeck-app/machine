import {
  candidacyCode,
  encryptAdminKey,
  finalCode as coreFinalCode,
  generateSigningKeyPair,
  keyId,
  newCandidacyRandom,
  signRegistration as coreSignRegistration,
  type RegistrationBody,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import type { AllowApi } from '../lib/allowFlow.js';
import type { ApproveContext, ApproveRow } from '../lib/approveFlow.js';
import type { ApprovalProgress } from '../lib/approvalTimeline.js';
import { validitySentence } from '../lib/approveFlow.js';
import { ApproveCandidacyPanel } from './ApproveCandidacyPanel.js';
import { recordAuditReport } from '../lib/auditReports.testUtil.js';

// The INLINE panel of ONE approval (no overlay: the Candidacies page has a timeline that must stay readable): loads the context (after the PIN), checks what needs no passphrase, shows who is enrolled and who is told, asks the passphrase
// (taken once, never kept), signs in the page, posts, then shows the result: one headline, the security code first, one line per machine, the raw report folded.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const CANDIDATE = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const PEER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };
const RANDOM = newCandidacyRandom();

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};

const row = (over: Partial<ApproveRow> = {}): ApproveRow => ({
  id: 'cand-1',
  name: CANDIDATE.name,
  hostname: 'LAPTOP-HOST',
  uuid: CANDIDATE.uuid,
  observedIp: '203.0.113.7',
  identityPublicKey: CANDIDATE.identity.publicKey,
  random: RANDOM,
  code: candidacyCode(CANDIDATE.identity.publicKey, RANDOM),
  rebind: false,
  problems: [],
  ...over,
});

const context = (over: Partial<ApproveContext> = {}): ApproveContext => ({
  ok: true,
  adminMachine: { uuid: ADMIN_MACHINE.uuid, name: ADMIN_MACHINE.name, identityPublicKey: ADMIN_MACHINE.identity.publicKey },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  candidate: { trusted: false },
  others: [registrationOf(PEER)],
  noticeRecipients: null,
  aliases: null,
  ...over,
});

// What the daemon answers per machine: one delivered directly, one waiting in the relay inbox (offline).
const DELIVERED_SERVER = { uuid: PEER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
const INBOX_LAPTOP = { uuid: CANDIDATE.uuid, name: 'laptop', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' };
const RETRY = `machine admin resend ${CANDIDATE.uuid}`;
const REPORT = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true,
  subject: { uuid: CANDIDATE.uuid, name: 'laptop' },
  failed: false,
  report: {},
  text: { out: '[ok] 2 document(s) stored by the relay for 1 machine(s)\n[info] the documents are sealed to each machine (the relay cannot read them).\n', err: '' },
  machines: [DELIVERED_SERVER, INBOX_LAPTOP],
  retry: RETRY,
  ...over,
});

interface Sent { method: string; path: string; body?: unknown }
function stubApi(answers: { context?: unknown; post?: Record<string, unknown> } = {}): AllowApi & { sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    async elevate() {},
    async get(path: string) {
      sent.push({ method: 'GET', path });
      if (path === '/admin-key') {
        return { ok: true, file: keyFile };
      }
      if (path === `/approve-context/${CANDIDATE.uuid}`) {
        return answers.context ?? context();
      }
      throw new Error(`no stub for GET ${path}`);
    },
    async post(path: string, body: unknown) {
      // The audit report of a failed action (decision 125) is not a document: kept apart (auditReports.testUtil.ts).
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      const answer = answers.post?.[path];
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer !== undefined) {
        return answer;
      }
      if (path.endsWith('/approve')) {
        return { ok: true, id: 'cand-1', message: 'Candidacy cand-1 approved' };
      }
      if (path === '/approval-codes') {
        return { ok: true };
      }
      return REPORT();
    },
  };
}

const setup = (api: AllowApi, props: { row?: ApproveRow; onProgress?: (p: ApprovalProgress | undefined) => void } = {}) => {
  const onClose = vi.fn();
  const onRunning = vi.fn();
  const onProgress = props.onProgress ?? vi.fn();
  render(<ApproveCandidacyPanel row={props.row ?? row()} api={api} onClose={onClose} onProgress={onProgress} onRunning={onRunning} />);
  return { onClose, onProgress, onRunning };
};

const approve = async (passphrase = PASSPHRASE): Promise<void> => {
  await userEvent.type(await screen.findByLabelText('Admin passphrase'), passphrase);
  await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
};

// The panel of the approval: a named region of the page, never a dialog.
const panel = (): HTMLElement => screen.getByRole('region', { name: /^Approval of / });

// The text of the panel without the raw report of the CLI (the details are a <pre>, shown as the daemon wrote it).
const withoutReport = (): string => {
  const copy = panel().cloneNode(true) as HTMLElement;
  copy.querySelectorAll('pre').forEach((p) => p.remove());
  return copy.textContent ?? '';
};

// One coloured element per outcome (fact: a class bg-success / info / warning / danger or text-success / danger); the buttons keep their own look.
const COLOURED = '[class*="bg-success"], [class*="bg-info"], [class*="bg-warning"], [class*="bg-danger"], [class*="text-success"], [class*="text-danger"]';
const colouredBoxes = (): HTMLElement[] => Array.from(panel().querySelectorAll<HTMLElement>(COLOURED)).filter((e) => e.closest('button') === null);

const CODE = coreFinalCode(CANDIDATE.identity.publicKey, admin.publicKey, RANDOM);
const resultShown = async () => screen.findByLabelText('Security code', {}, { timeout: 20_000 });

describe('ApproveCandidacyPanel: before the passphrase', () => {
  it('is short: ONE help sentence (who trusts it, for how long, what happens after), the passphrase field from the first render, no Details toggle, no hostname or uuid (the page row has them)', async () => {
    setup(stubApi());
    const field = await screen.findByLabelText('Admin passphrase');
    const dialog = panel();
    const help = screen.getByText(validitySentence('laptop', ['server']));
    // The field is there with the primary button at once: one click on it validates and signs, no intermediate step.
    expect(screen.getByRole('button', { name: 'Sign and approve' })).toBeEnabled();
    expect(help.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: /details/i })).toBeNull();
    expect(screen.queryByText('LAPTOP-HOST')).toBeNull();
    expect(dialog.textContent).not.toContain(CANDIDATE.uuid);
    expect(dialog.textContent).not.toContain('203.0.113.7');
    // The candidacy code itself is not displayed (decision 55): only the security code, after the approval.
    expect(document.body.textContent).not.toContain(candidacyCode(CANDIDATE.identity.publicKey, RANDOM));
    expect(field).toHaveValue('');
    // Nothing coloured: the help is plain text.
    expect(colouredBoxes()).toEqual([]);
  });

  it('the first machine of the network says who trusts it without naming nobody', async () => {
    const self = row({ name: ADMIN_MACHINE.name, uuid: ADMIN_MACHINE.uuid, identityPublicKey: ADMIN_MACHINE.identity.publicKey, code: candidacyCode(ADMIN_MACHINE.identity.publicKey, RANDOM) });
    const api = stubApi({ context: context({ others: [] }) });
    api.get = async (path: string) => (path === '/admin-key' ? { ok: true, file: keyFile } : context({ others: [] }));
    setup(api, { row: self });
    expect(await screen.findByText(validitySentence('desktop', []))).toBeInTheDocument();
  });

  it('the key hint is the description of the passphrase field', async () => {
    const api = stubApi();
    api.get = async (path: string) => (path === '/admin-key' ? { ok: true, file: JSON.stringify({ ...JSON.parse(keyFile), hint: 'the street of my first school' }) } : context());
    setup(api);
    expect(await screen.findByText('Hint: the street of my first school')).toBeInTheDocument();
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
  });

  it('a code that does not match the key and random: the panel refuses loudly, there is no passphrase field and nothing was signed', async () => {
    const api = stubApi();
    setup(api, { row: row({ identityPublicKey: generateSigningKeyPair().publicKey }) });
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not match/);
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('a rebind of the relay binding and a machine revoked earlier are said before the passphrase, as one warning each', async () => {
    setup(stubApi({ context: context({ candidate: { trusted: true, name: 'laptop', identityPublicKey: CANDIDATE.identity.publicKey, revokedSerial: 9 } }) }), { row: row({ rebind: true, boundTokenLabel: 'old laptop' }) });
    await screen.findByLabelText('Admin passphrase');
    expect(screen.getByText(/REVOKED here earlier \(serial 9\)/)).toBeInTheDocument();
    expect(screen.getByText(/old laptop/)).toBeInTheDocument();
    expect(colouredBoxes()).toHaveLength(2);
  });

  it('the passphrase has its fixed hidden username twin for the password manager', async () => {
    setup(stubApi());
    const field = await screen.findByLabelText('Admin passphrase');
    const twin = document.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(twin).not.toBeNull();
    expect(twin.value).toBe('machine-admin');
    expect(twin.readOnly).toBe(true);
    expect(twin.getAttribute('aria-hidden')).toBe('true');
    expect(twin.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a candidate that chose its own allow list: the notice is above the passphrase field, and Sign and approve stays available', async () => {
    setup(stubApi(), { row: row({ policyMode: 'local' }) });
    const field = await screen.findByLabelText('Admin passphrase');
    const notice = screen.getByText(/will manage its own allow list/);
    expect(notice.textContent).toContain('Policies you sign for it will be refused there');
    // Before the field in the document: read before typing.
    expect(notice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign and approve' })).toBeEnabled();
  });

  it('a candidate that chose the admin, or declared nothing: no allow-list notice', async () => {
    setup(stubApi(), { row: row({ policyMode: 'admin' }) });
    await screen.findByLabelText('Admin passphrase');
    expect(screen.queryByText(/manage its own allow list/)).toBeNull();
  });

  it('asks the passphrase even while a key is held in this page (no unlock window), with no "Keep unlocked for"', async () => {
    adminKeyHolder.hold({ privateKey: {} as CryptoKey, publicKeyRaw: new Uint8Array(32), publicKey: 'p', keyId: 'k'.repeat(32), lock: () => undefined, isLocked: () => false });
    setup(stubApi());
    expect(await screen.findByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
  });

  it('Cancel closes without signing', async () => {
    const api = stubApi();
    const { onClose } = setup(api);
    await screen.findByLabelText('Admin passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('has no timeline of its own, in no phase: the progress is the timeline of the page (admin-ui.md, "Approve flow UX fixes")', async () => {
    setup(stubApi());
    const dialog = panel();
    expect(within(dialog).queryByText('Documents distributed')).toBeNull();
    await screen.findByLabelText('Admin passphrase');
    expect(within(dialog).queryByText('Passphrase and signature')).toBeNull();
    expect(dialog.querySelector('ol')).toBeNull();
    expect(dialog.querySelector('[data-part="aside"]')).toBeNull();
  });
});

describe('ApproveCandidacyPanel: the approval', () => {
  it('signs in the page, posts the approval then the documents, shows the result; the passphrase is nowhere afterwards', async () => {
    const api = stubApi();
    const { onProgress } = setup(api);
    await approve();
    expect(await resultShown()).toHaveTextContent(CODE);
    // The security code is handed to the module right after the approval, before the delivery (the relay purges the random of an approved candidacy).
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual([`GET /approve-context/${CANDIDATE.uuid}`, 'GET /admin-key', 'GET /admin-key', 'POST /candidacies/cand-1/approve', 'POST /approval-codes', 'POST /approve-distribute']);
    expect(api.sent.find((s) => s.path === '/approval-codes')?.body).toEqual({ uuid: CANDIDATE.uuid, name: 'laptop', code: CODE });
    expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
    expect(document.body.innerHTML).not.toContain(PASSPHRASE);
    expect(adminKeyHolder.current()).toBeNull();
    const seen = (onProgress as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as ApprovalProgress);
    expect(seen.map((p) => [p.signed, p.approved, p.delivery])).toEqual([[true, false, undefined], [true, true, undefined], [true, true, 'delivered']]);
    expect(seen.at(-1)?.waiting).toBe(1);
  }, 60_000);

  it('while the documents are sent the form is ONE short line "Sending the documents..." with a spinner, the confirm button keeps its label and is off, the field stays mounted', async () => {
    const api = stubApi();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const post = api.post.bind(api);
    api.post = async (path: string, body: unknown) => {
      if (path === '/approve-distribute') {
        await gate;
      }
      return post(path, body);
    };
    setup(api);
    await approve();
    expect(await screen.findByRole('status', { name: 'Sending the documents...' }, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign and approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByLabelText('Admin passphrase')).not.toBeVisible();
    expect(screen.queryByText(/Enrolls laptop/)).not.toBeVisible();
    release();
    await resultShown();
  }, 60_000);

  it('the result: ONE plain sentence (no colour at all when everything was delivered or waits in the relay inbox), THEN the security code with its sentence and NO comparison button (the comparison is made on the candidate machine); no per-machine list, no details', async () => {
    setup(stubApi());
    await approve();
    await resultShown();
    const text = panel().textContent ?? '';
    expect(panel()).toHaveTextContent('laptop approved');
    const at = (s: string): number => text.indexOf(s);
    expect(at('1 machine took the documents; laptop has the documents waiting in the relay inbox')).toBeGreaterThan(-1);
    expect(at('took the documents')).toBeLessThan(at(CODE));
    expect(at(CODE)).toBeLessThan(at('Compare it with the code shown on laptop'));
    // The page records nothing about the comparison: no button, the instruction says where to answer and what to run when the codes differ.
    expect(screen.queryByRole('button', { name: /Codes match|Codes differ/ })).toBeNull();
    expect(text).toMatch(/must read exactly the same on laptop/);
    expect(text).toContain('Compare it with the code shown on laptop and answer there: N if they differ, then run machine admin revoke laptop on this machine.');
    expect(screen.getByText('machine admin revoke laptop').tagName).toBe('CODE');
    expect(text).not.toContain('`');
    expect(text).toMatch(/decisive confirmation is made on laptop/);
    // The machine that waits is named in the sentence, never listed, never "offline".
    expect(text).toMatch(/no direct connection when sent/);
    expect(text).not.toMatch(/offline|when it is back/i);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: /details/i })).toBeNull();
    expect(colouredBoxes()).toEqual([]);
  }, 60_000);

  it('the result view takes the focus (the region of the panel: its name is read, Enter presses nothing), the page body never has it', async () => {
    setup(stubApi());
    await approve();
    await resultShown();
    await waitFor(() => expect(panel()).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  }, 60_000);

  it('the first machine of the network: one plain sentence, no list, the code is still shown', async () => {
    const self = row({ name: ADMIN_MACHINE.name, uuid: ADMIN_MACHINE.uuid, identityPublicKey: ADMIN_MACHINE.identity.publicKey, code: candidacyCode(ADMIN_MACHINE.identity.publicKey, RANDOM) });
    const api = stubApi({ context: context({ others: [] }) });
    api.get = async (path: string) => (path === '/admin-key' ? { ok: true, file: keyFile } : context({ others: [] }));
    setup(api, { row: self });
    await approve();
    await resultShown();
    expect(screen.getByText('No other machine to tell: this is the first machine of the network.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
    expect(colouredBoxes()).toEqual([]);
  }, 60_000);

  it('a machine enrolled before (revoked here earlier): "No code to compare" is a plain sentence; no code, no buttons, nothing kept; the timeline learns it', async () => {
    const api = stubApi({ context: context({ candidate: { trusted: false, revokedSerial: 3 } }) });
    const { onProgress } = setup(api);
    await approve();
    const sentence = await screen.findByText('No code to compare: this machine already trusts your admin key.', {}, { timeout: 20_000 });
    expect(sentence.closest(COLOURED)).toBeNull();
    expect(screen.queryByLabelText('Security code')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Codes match' })).toBeNull();
    expect(api.sent.some((s) => s.path === '/approval-codes')).toBe(false);
    // The delivery is still reported.
    expect(screen.getByText(/took the documents/)).toBeInTheDocument();
    expect((onProgress as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]).toMatchObject({ noCode: true, delivery: 'delivered' });
  }, 60_000);

  it('a wrong passphrase: the error is shown with the panel still open, the field is empty and back in the form, nothing was posted, and the person can type again', async () => {
    const api = stubApi();
    const { onProgress } = setup(api);
    await approve('not the passphrase');
    const alert = await screen.findByRole('alert', {}, { timeout: 20_000 });
    // What to do first, the message of the core as the detail, and the focus is back in the field.
    expect(alert).toHaveTextContent('Nothing was signed. Retype the passphrase.');
    expect(alert).toHaveTextContent('wrong passphrase or damaged key file');
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toHaveFocus());
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toHaveValue(''));
    expect(screen.getByRole('button', { name: 'Sign and approve' })).toBeEnabled();
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
    // The page proved nothing: the timeline goes back to what the module computed.
    expect((onProgress as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]).toBeUndefined();
  }, 60_000);

  it('the approval is refused by the backend: its message is shown with the cause, no code is shown (nothing was approved), nothing is kept', async () => {
    const api = stubApi({ post: { '/candidacies/cand-1/approve': new Error('the candidacy is no longer pending. Nothing was approved') } });
    setup(api);
    await approve();
    expect(await screen.findByRole('alert', {}, { timeout: 20_000 })).toHaveTextContent(/no longer pending/);
    expect(screen.queryByLabelText('Security code')).toBeNull();
    expect(api.sent.some((s) => s.path === '/approval-codes')).toBe(false);
  }, 60_000);

  it('a failed delivery: ONE danger Notice, ONE line that says what to do (Retry delivery), no command on screen until the details are opened; the code is still shown (the approval stands)', async () => {
    const api = stubApi({ post: { '/approve-distribute': new Error('the daemon is not running') } });
    setup(api);
    await approve();
    await resultShown();
    expect(screen.getByRole('alert')).toHaveTextContent(/NOT told/);
    expect(colouredBoxes()).toHaveLength(1);
    expect(screen.getByRole('listitem')).toHaveTextContent('Use "Retry delivery"');
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    // The command is in the folded details only, ONCE, with no literal backtick.
    expect(document.body.textContent).not.toContain(RETRY);
    expect(screen.queryByText(/the daemon is not running/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/the daemon is not running/)).toBeInTheDocument();
    expect(screen.getAllByText(RETRY)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(withoutReport()).not.toContain('`');
    // The documents are not delivered: the comparison is not offered, one line says why, the code is still readable.
    expect(screen.queryByText(/Compare it with the code shown on laptop/)).toBeNull();
    expect(screen.getByText(/Comparing the codes waits until every machine has its documents/)).toBeInTheDocument();
    expect(screen.getByLabelText('Security code')).toHaveTextContent(CODE);
  }, 60_000);

  it('a delivery that partly failed: ONE warning Notice, the failing machine alone in the list, the waiting one named in the sentence; Retry delivery sends it again WITHOUT the passphrase and the comparison is then offered', async () => {
    const failed = { uuid: PEER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`${RETRY}\`` };
    const partial = REPORT({ failed: true, machines: [failed, INBOX_LAPTOP], text: { out: '', err: `[error] server (x): peer document not stored: relay down\n[warn] the approval stands. Run \`${RETRY}\` to send what is missing\n` } });
    const api = stubApi({ post: { '/approve-distribute': partial, '/delivery-retry': REPORT() } });
    const { onProgress } = setup(api);
    await approve();
    await resultShown();
    expect(colouredBoxes()).toHaveLength(1);
    const items = within(screen.getByRole('list', { name: 'Machines that need attention' })).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('server was not told: documents not stored. Use "Retry delivery".');
    expect(panel()).toHaveTextContent('laptop has the documents waiting in the relay inbox');
    expect(document.body.textContent).not.toContain(RETRY);
    expect(screen.queryByText(/Compare it with the code shown on laptop/)).toBeNull();
    expect(screen.queryByText(/relay down/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/relay down/)).toBeInTheDocument();
    const before = api.sent.length;
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText(/1 machine took the documents/)).toBeInTheDocument();
    // Only the uuid went to the daemon, no key file was read and no passphrase asked again.
    expect(api.sent.slice(before)).toEqual([{ method: 'POST', path: '/wake', body: { machine: PEER.uuid, ifConfigured: true } }, { method: 'POST', path: '/delivery-retry', body: { uuid: CANDIDATE.uuid } }]);
    expect(screen.queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(screen.queryByRole('button', { name: /details/i })).toBeNull();
    expect(colouredBoxes()).toEqual([]);
    expect(screen.getByLabelText('Security code')).toHaveTextContent(CODE);
    expect(screen.getByText(/Compare it with the code shown on laptop/)).toBeInTheDocument();
    expect((onProgress as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]).toMatchObject({ delivery: 'delivered' });
  }, 60_000);

  it('a machine that REFUSED the documents is worded as a refusal with its cause, never as waiting; the daemon cause is shown when it gives one', async () => {
    const refused = { uuid: PEER.uuid, name: 'server', state: 'inbox', code: 'refused', reason: 'refused', next: 'nothing to do', cause: 'the registration of this machine expired' };
    const api = stubApi({ post: { '/approve-distribute': REPORT({ machines: [refused] }) } });
    setup(api);
    await approve();
    await resultShown();
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('server refused the documents (the registration of this machine expired).');
    expect(panel().textContent).not.toMatch(/waiting|offline/i);
    expect(colouredBoxes()).toHaveLength(1);
  }, 60_000);

  it('a retry the daemon refuses (it restarted: nothing is held) is an alert with its words; the button stays and the command is in the details', async () => {
    const failed = { uuid: PEER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: 'nothing to do' };
    const api = stubApi({ post: { '/approve-distribute': REPORT({ failed: true, machines: [failed] }), '/delivery-retry': new Error('the daemon holds nothing to retry for this machine (it restarted)') } });
    setup(api);
    await approve();
    await resultShown();
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByText(/the daemon holds nothing to retry for this machine/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(RETRY)).toBeInTheDocument();
  }, 60_000);

  it('the code could not be kept for later: said next to the code, with why, and the code stays on screen', async () => {
    const api = stubApi({ post: { '/approval-codes': new Error('approval-codes.json is damaged: delete it') } });
    setup(api);
    await approve();
    expect(await resultShown()).toHaveTextContent(CODE);
    expect(await screen.findByText(/could not be kept for later.*damaged.*note it now/s)).toBeInTheDocument();
  }, 60_000);

  it('there is NO "Codes match" / "Codes differ" button and nothing about a recorded answer: the comparison is made on the candidate machine, the progress never claims it', async () => {
    const api = stubApi();
    const { onProgress } = setup(api);
    await approve();
    await resultShown();
    expect(screen.queryByRole('button', { name: /Codes match|Codes differ/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Comparison recorded|Codes differ: do NOT/);
    expect(colouredBoxes()).toEqual([]);
    for (const call of (onProgress as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[0]).not.toHaveProperty('codes');
    }
  }, 60_000);

  it('an approval without a code to compare (enrolled before) shows no instruction to compare either', async () => {
    setup(stubApi({ context: context({ candidate: { trusted: false, revokedSerial: 3 } }) }));
    await approve();
    await screen.findByText('No code to compare: this machine already trusts your admin key.', {}, { timeout: 20_000 });
    expect(screen.queryByText(/Compare it with the code shown/)).toBeNull();
  }, 60_000);
});

describe('ApproveCandidacyPanel: never an overlay', () => {
  const noDialog = (): void => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    expect(document.querySelector('[data-state="open"][role="dialog"]')).toBeNull();
  };

  it('no dialog, no modal in any phase: checking, the passphrase, signing, sending the documents, the result', async () => {
    const api = stubApi();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const post = api.post.bind(api);
    api.post = async (path: string, body: unknown) => {
      if (path === '/approve-distribute') {
        await gate;
      }
      return post(path, body);
    };
    const { onRunning } = setup(api);
    noDialog();
    await screen.findByLabelText('Admin passphrase');
    noDialog();
    await approve();
    expect(await screen.findByRole('status', { name: 'Sending the documents...' }, { timeout: 20_000 })).toBeInTheDocument();
    noDialog();
    // The page is told an approval is running (it refuses a second one), then that it is not.
    expect(onRunning).toHaveBeenLastCalledWith(true);
    release();
    await resultShown();
    noDialog();
    expect(onRunning).toHaveBeenLastCalledWith(false);
  }, 60_000);
});
