import { encryptAdminKey, generateSigningKeyPair, keyId, signNoticeRecipients, signRegistration as coreSignRegistration, verifyNoticeRecipients, type RegistrationBody, type SignedNoticeRecipients } from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { NOTICE_RECIPIENTS_SUBJECT_UUID } from '../lib/noticeRecipientsFlow.js';
import type { MachineTableRow } from './MachinesTable.js';
import { NoticeRecipientsPanel } from './NoticeRecipientsPanel.js';

// The panel of the Machines page that says who receives request notices and lets the admin change it: PIN, the machines as checkboxes, the live summary, the confirmation,
// signed in the page (the passphrase, or the key the page holds), the result with Retry delivery. The app-core shell is a stub on globalThis; the module backend is a recording fake.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE, { hint: 'the street of my first school' }));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SELF = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const LAPTOP = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const SERVER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };

const ROWS: MachineTableRow[] = [
  { uuid: SELF.uuid, name: SELF.name, self: true, role: 'this machine', receivesNotices: 'yes' },
  { uuid: LAPTOP.uuid, name: LAPTOP.name, self: false, role: 'peer', receivesNotices: 'no' },
  { uuid: SERVER.uuid, name: SERVER.name, self: false, role: 'peer', receivesNotices: 'no' },
];

const registration = (m: { uuid: string; name: string; identity: { publicKey: string } }) => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const listOf = (recipients: string[]): SignedNoticeRecipients =>
  signNoticeRecipients({ v: 1, adminKeyId: keyId(admin.publicKey), serial: NOW - 50, issuedAt: NOW - 50, recipients: [...recipients].sort() }, admin.privateKeyPkcs8);

const RETRY = 'machine admin notify-to desktop laptop';
const INBOX = { uuid: SERVER.uuid, name: 'server', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' };
const FAILED = { uuid: SERVER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: 'run it' };
const DELIVERED = { uuid: SERVER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
const delivery = (over: Record<string, unknown>) => ({ failed: false, report: {}, text: { out: '[ok] stored by the relay\n', err: '' }, machines: [INBOX], ...over });
const contextOf = (over: Record<string, unknown> = {}) => ({
  ok: true,
  adminMachine: { uuid: SELF.uuid, name: SELF.name },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  current: listOf([SELF.uuid]),
  machines: [{ uuid: SELF.uuid, name: SELF.name }, { uuid: LAPTOP.uuid, name: 'laptop' }, { uuid: SERVER.uuid, name: 'server' }],
  recipients: [registration(LAPTOP), registration(SERVER)],
  max: 8,
  ...over,
});

const state: { context: unknown; answer: unknown; retry: unknown } = { context: undefined, answer: undefined, retry: undefined };
interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
const answer = (value: unknown): unknown => {
  if (value instanceof Error) {
    throw value;
  }
  if (value === undefined) {
    throw new Error('unexpected call');
  }
  return value;
};
const posts = (): Call[] => calls.filter((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'));

beforeEach(() => {
  calls = [];
  state.context = contextOf();
  state.answer = { ok: true, serial: NOW, recipients: [], changed: true, retry: RETRY, ...delivery({}) };
  state.retry = undefined;
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (url === 'GET /api/modules/machine/notice-recipients-context') {
      return answer(state.context);
    }
    if (url === 'GET /api/modules/machine/admin-key') {
      return { file: keyFile };
    }
    if (url === 'POST /api/modules/machine/notice-recipients') {
      return answer(state.answer);
    }
    if (url === 'POST /api/modules/machine/delivery-retry') {
      return answer(state.retry);
    }
    if (url === 'POST /api/modules/machine/admin-action-failed') {
      return { ok: true };
    }
    throw new Error(`unexpected call ${url}`);
  };
  elevate = vi.fn(async () => undefined);
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  adminKeyHolder.lock();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const open = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Change recipients' }));
  return screen.findByRole('group', { name: 'Notice recipients' });
};
const box = (group: HTMLElement, name: string) => within(group).getByRole('checkbox', { name: new RegExp(`^${name}`) });
const saveButton = (group: HTMLElement) => within(group).getByRole('button', { name: 'Save' });

describe('the resting state', () => {
  it('one line with who receives notices (from the rows) and one button, nothing else', () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    expect(screen.getByTestId('notice-recipients')).toHaveTextContent('Request notices go to desktop.');
    expect(screen.getByRole('button', { name: 'Change recipients' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(elevate).not.toHaveBeenCalled();
  });

  it('the sentence of the daemon (with the list serial) wins over the one built from the rows', () => {
    render(<NoticeRecipientsPanel rows={ROWS} text="Request notices go to desktop (list serial 4)." />);
    expect(screen.getByTestId('notice-recipients')).toHaveTextContent('Request notices go to desktop (list serial 4).');
  });

  it('nobody known: says so, never an empty line', () => {
    render(<NoticeRecipientsPanel rows={ROWS.map((r) => ({ ...r, receivesNotices: 'no' }))} />);
    expect(screen.getByTestId('notice-recipients')).toHaveTextContent(/Nobody receives request notices|not known/i);
  });
});

describe('the form', () => {
  it('Change asks the PIN once, reads the context, lists every machine (this one marked) with the current ones ticked; no change yet: Save is off with its reason', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    const group = await open();
    expect(elevate).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.url)).toContain('GET /api/modules/machine/notice-recipients-context');
    expect(box(group, 'desktop')).toBeChecked();
    expect(within(group).getByText(/this machine/)).toBeInTheDocument();
    expect(box(group, 'laptop')).not.toBeChecked();
    expect(box(group, 'server')).not.toBeChecked();
    expect(group).toHaveTextContent('No change');
    expect(saveButton(group)).toBeDisabled();
    expect(posts()).toEqual([]);
  });

  it('ticking and unticking says what will change, in one line', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    const group = await open();
    await userEvent.click(box(group, 'server'));
    expect(group).toHaveTextContent('Adds server.');
    await userEvent.click(box(group, 'desktop'));
    expect(group).toHaveTextContent('Adds server. Removes desktop.');
    expect(saveButton(group)).toBeEnabled();
    await userEvent.click(box(group, 'server'));
    await userEvent.click(box(group, 'desktop'));
    expect(group).toHaveTextContent('No change');
    expect(saveButton(group)).toBeDisabled();
  });

  it('nothing ticked: Save is off and the line says why and where the terminal does it', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    const group = await open();
    await userEvent.click(box(group, 'desktop'));
    expect(saveButton(group)).toBeDisabled();
    expect(group).toHaveTextContent(/nobody would receive notices.*deny/i);
  });

  it('at most the maximum: the other boxes are off once it is reached, with the reason', async () => {
    state.context = contextOf({ max: 2, current: listOf([SELF.uuid, LAPTOP.uuid]) });
    render(<NoticeRecipientsPanel rows={ROWS} />);
    const group = await open();
    expect(box(group, 'server')).toBeDisabled();
    expect(box(group, 'desktop')).toBeEnabled();
    expect(group).toHaveTextContent('At most 2 recipients');
    await userEvent.click(box(group, 'laptop'));
    expect(box(group, 'server')).toBeEnabled();
  });

  it('Cancel goes back to the resting line and posts nothing', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    const group = await open();
    await userEvent.click(box(group, 'server'));
    await userEvent.click(within(group).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Change recipients' })).toBeInTheDocument();
    expect(posts()).toEqual([]);
  });

  it('a context that cannot be read (no admin key here) is said with its cause and fix, no checkbox, a way back', async () => {
    state.context = new Error('this machine has no admin key (x does not exist): run this page on the machine that holds the admin key (`machine admin init` creates it). Nothing was signed');
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change recipients' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no admin key.*machine admin init/s);
    expect(screen.queryByRole('checkbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Change recipients' })).toBeInTheDocument();
  });
});

describe('the confirmation and the signature', () => {
  const choose = async (group: HTMLElement) => {
    await userEvent.click(box(group, 'laptop'));
    await userEvent.click(box(group, 'desktop'));
  };

  it('Save opens the confirmation: what is added and removed, the full list, the plain warning, the passphrase, Sign and save', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    expect(dialog).toHaveTextContent('Added');
    // Added and Recipients both say laptop; Removed says desktop.
    expect(dialog).toHaveTextContent(/Added\s*laptop/);
    expect(dialog).toHaveTextContent(/Removed\s*desktop/);
    expect(dialog).toHaveTextContent(/Recipients\s*laptop/);
    expect(dialog).toHaveTextContent(/Information only.*grants no right.*every trusted machine/s);
    expect(within(dialog).getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign and save' })).toBeInTheDocument();
    expect(posts()).toEqual([]);
  });

  it('signs with the passphrase and posts exactly { signed, documents }; the posted list verifies; the result names the recipients; the page re-reads', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<NoticeRecipientsPanel rows={ROWS} onRefresh={onRefresh} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    const result = await screen.findByRole('dialog', { name: 'Request notice recipients saved' });
    expect(result).toBeInTheDocument();
    const post = posts().find((c) => c.url.endsWith('/notice-recipients'));
    const body = post?.body as { signed: SignedNoticeRecipients; documents: unknown[] };
    expect(Object.keys(body).sort()).toEqual(['documents', 'signed']);
    expect(verifyNoticeRecipients(body.signed, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: true });
    expect(body.signed.body.recipients).toEqual([LAPTOP.uuid]);
    expect(body.documents).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain(PASSPHRASE);
    await waitFor(() => expect(onRefresh).toHaveBeenCalledWith('machines'));
    await userEvent.click(within(result).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Change recipients' })).toBeInTheDocument();
  });

  it('with the key held by the page: no passphrase field, one click signs, the key file is not read again', async () => {
    adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }), { ms: 60_000 });
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    await screen.findByRole('dialog', { name: 'Request notice recipients saved' });
    expect(calls.filter((c) => c.url === 'GET /api/modules/machine/admin-key')).toHaveLength(0);
    expect(posts().some((c) => c.url.endsWith('/notice-recipients'))).toBe(true);
  });

  it('an empty passphrase is refused in the dialog, nothing is posted', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/passphrase.*Nothing was signed/s);
    expect(posts()).toEqual([]);
  });

  it('a wrong passphrase is the error of the dialog, which stays open', async () => {
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), 'not the passphrase at all');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(posts().some((c) => c.url.endsWith('/notice-recipients'))).toBe(false);
  });

  it('the daemon refuses (a newer list was installed): its words are shown in the dialog, with the fix, and the dialog stays open', async () => {
    state.answer = new Error('the list the page signed (serial 1) does not replace the one held here (serial 2): reload the page and try again. Nothing was installed');
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/does not replace.*reload the page and try again/s);
  });

  it('a partial delivery offers Retry delivery, which goes through the reserved subject uuid without any passphrase', async () => {
    state.answer = { ok: true, serial: NOW, recipients: [], changed: true, retry: RETRY, ...delivery({ failed: true, text: { out: '', err: '[error] server (x): notice-recipients document not stored: relay down\n' }, machines: [FAILED] }) };
    state.retry = { ok: true, failed: false, report: {}, text: { out: '[ok] delivered\n', err: '' }, machines: [DELIVERED], retry: RETRY };
    render(<NoticeRecipientsPanel rows={ROWS} />);
    await choose(await open());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change who receives request notices?' });
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and save' }));
    const result = await screen.findByRole('dialog', { name: 'Request notice recipients saved' });
    await userEvent.click(within(result).getByRole('button', { name: 'Retry delivery' }));
    await waitFor(() => expect(posts().some((c) => c.url.endsWith('/delivery-retry'))).toBe(true));
    expect(posts().find((c) => c.url.endsWith('/delivery-retry'))?.body).toEqual({ uuid: NOTICE_RECIPIENTS_SUBJECT_UUID });
  });
});
