import { encryptAdminKey, generateSigningKeyPair, keyId, pairSecretDocumentContext, sealTo, signAliases, signRegistration as coreSignRegistration, type RegistrationBody, type SignedAliases } from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ALIASES_SUBJECT_UUID } from '../lib/aliasesFlow.js';
import { MachinesTable, type MachineTableRow } from './MachinesTable.js';
import { getByVisibleText, hoverTip, makeEveryTextLookCut } from '../testTooltip.js';

// Rename and Aliases from the Machines page, as a user drives them: the row actions, the dialog of each (PIN, the plan said before the passphrase, the passphrase typed now,
// signed in the page), the result with Retry delivery. The app-core shell is a stub on globalThis; the module backend is a recording fake. Real crypto.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE, { hint: 'the street of my first school' }));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SELF = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const LAPTOP = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const SERVER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };

const ROWS: MachineTableRow[] = [
  { uuid: SELF.uuid, name: SELF.name, self: true, role: 'this machine', aliasesText: '', reachable: 'this machine' },
  { uuid: LAPTOP.uuid, name: LAPTOP.name, self: false, role: 'peer', aliasesText: '', reachable: 'direct' },
  { uuid: SERVER.uuid, name: SERVER.name, self: false, role: 'peer', aliasesText: '', reachable: 'unknown' },
];

const registration = (m: { uuid: string; name: string; identity: { publicKey: string } }) => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const listOf = (entries: Array<{ alias: string; uuid: string }>): SignedAliases =>
  signAliases({ v: 1, adminKeyId: keyId(admin.publicKey), serial: NOW - 50, issuedAt: NOW - 50, entries }, admin.privateKeyPkcs8);

const RENAME_RETRY = 'machine admin rename box box';
const ALIASES_RETRY = 'machine admin alias send';
const INBOX = { uuid: SERVER.uuid, name: 'server', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' };
const FAILED = { uuid: SERVER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: 'run it' };
const DELIVERED = { uuid: SERVER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' };
const delivery = (over: Record<string, unknown>) => ({ failed: false, report: {}, text: { out: '[ok] stored by the relay\n', err: '' }, machines: [INBOX], ...over });

const state: { renameContext: unknown; renameAnswer: unknown; aliasesContext: unknown; aliasesAnswer: unknown; retry: unknown } = {
  renameContext: undefined,
  renameAnswer: undefined,
  aliasesContext: undefined,
  aliasesAnswer: undefined,
  retry: undefined,
};
const renameContext = () => ({
  ok: true,
  adminMachine: SELF,
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  machine: { uuid: LAPTOP.uuid, name: 'laptop', serial: NOW - 100, keyId: keyId(LAPTOP.identity.publicKey) },
  current: registration(LAPTOP),
  self: null,
  machines: [SELF, { uuid: LAPTOP.uuid, name: 'laptop' }, { uuid: SERVER.uuid, name: 'server' }],
  networkAliases: {},
  revokedUpTo: null,
  others: [registration(SERVER)],
  noticeRecipients: null,
});
// The context of THIS machine (decision 120): no registration held, a self block, every peer to tell, the pair secret of each pair sealed by the daemon.
const selfRenameContext = () => ({
  ok: true,
  adminMachine: { uuid: SELF.uuid, name: SELF.name },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  machine: { uuid: SELF.uuid, name: SELF.name, serial: 0, keyId: keyId(SELF.identity.publicKey) },
  current: null,
  self: {
    identityPublicKey: SELF.identity.publicKey,
    heldSerial: 0,
    sealedPairSecrets: Object.fromEntries([LAPTOP, SERVER].map((m) => [m.uuid, sealTo(m.identity.publicKey, Buffer.alloc(32, 7), pairSecretDocumentContext(SELF.uuid, m.uuid, SELF.uuid))])),
  },
  machines: [{ uuid: SELF.uuid, name: SELF.name }, { uuid: LAPTOP.uuid, name: 'laptop' }, { uuid: SERVER.uuid, name: 'server' }],
  networkAliases: {},
  revokedUpTo: null,
  others: [registration(LAPTOP), registration(SERVER)],
  noticeRecipients: null,
});
const aliasesContext = (over: Record<string, unknown> = {}) => ({
  ok: true,
  adminMachine: SELF,
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  current: listOf([{ alias: 'srv', uuid: SERVER.uuid }]),
  machines: [SELF, { uuid: LAPTOP.uuid, name: 'laptop' }, { uuid: SERVER.uuid, name: 'server' }],
  revoked: [],
  recipients: [registration(LAPTOP), registration(SERVER)],
  ...over,
});

interface Call { url: string; body: unknown; headers: Record<string, string> | undefined }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
const answer = (value: unknown): unknown => {
  if (value instanceof Error) throw value;
  if (value === undefined) throw new Error('unexpected call');
  return value;
};

beforeEach(() => {
  calls = [];
  state.renameContext = renameContext();
  state.renameAnswer = { ok: true, subject: { uuid: LAPTOP.uuid, name: 'box' }, retry: RENAME_RETRY, ...delivery({}) };
  state.aliasesContext = aliasesContext();
  state.aliasesAnswer = { ok: true, serial: NOW, entries: [], changed: true, retry: ALIASES_RETRY, ...delivery({}) };
  state.retry = undefined;
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown, headers?: Record<string, string>) => {
    calls.push({ url, body, headers });
    if (url === `GET /api/modules/machine/rename-context/${LAPTOP.uuid}`) return answer(state.renameContext);
    if (url === `GET /api/modules/machine/rename-context/${SELF.uuid}`) return selfRenameContext();
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/rename') return answer(state.renameAnswer);
    if (url === 'GET /api/modules/machine/aliases-context') return answer(state.aliasesContext);
    if (url === 'POST /api/modules/machine/aliases') return answer(state.aliasesAnswer);
    if (url === 'POST /api/modules/machine/delivery-retry') return answer(state.retry);
    throw new Error(`unexpected call ${url}`);
  };
  elevate = vi.fn(async () => undefined);
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const tableRow = (name: string): HTMLElement => getByVisibleText(name, screen.getByRole('table')).closest('tr') as HTMLElement;

describe('the row actions', () => {
  it('Rename and Aliases are offered on EVERY row, this machine included (decision 120); each next to Revoke in the narrow action column', () => {
    render(<MachinesTable rows={ROWS} />);
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Rename laptop' })).toBeInTheDocument();
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Aliases laptop' })).toBeInTheDocument();
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Revoke laptop' })).toBeInTheDocument();
    expect(within(tableRow('desktop')).getByRole('button', { name: 'Rename desktop' })).toBeInTheDocument();
    expect(within(tableRow('desktop')).queryByRole('button', { name: /^Revoke/ })).toBeNull();
    expect(within(tableRow('desktop')).queryByText(/Revoke/)).toBeNull();
    expect(within(tableRow('desktop')).getByRole('button', { name: 'Aliases desktop' })).toBeInTheDocument();
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Rename laptop' }).closest('td')?.className).toMatch(/whitespace-nowrap/);
  });

  it('with a name of 70 characters the actions are still in the row (the name is cut with its whole text as the tooltip)', async () => {
    // jsdom measures nothing: the dsl-ui Text tooltip opens only when the text is cut, so every text looks cut in this test.
    onTestFinished(makeEveryTextLookCut());
    const long = 'a-very-long-machine-name-'.repeat(3).slice(0, 70);
    render(<MachinesTable rows={[{ ...ROWS[1]!, name: long }]} />);
    const row = tableRow(long);
    for (const label of [`Rename ${long}`, `Aliases ${long}`, `Revoke ${long}`]) {
      expect(within(row).getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(await hoverTip(getByVisibleText(long, row))).toBe(long);
  });
});

describe('Rename', () => {
  it('opens that machine (PIN first, module header): a name the CLI would refuse is said under the field before the passphrase; Cancel signs nothing and gives the focus back to the button', async () => {
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Rename laptop?');
    expect(elevate).toHaveBeenCalledTimes(1);
    const field = await screen.findByLabelText('New name');
    await userEvent.type(field, 'server');
    expect(dialog).toHaveTextContent(/already used by machine "server".*pick another name/);
    await userEvent.clear(field);
    await userEvent.type(field, 'My Box');
    expect(dialog).toHaveTextContent('Will be saved as: my-box (you typed "My Box")');
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
    expect(calls.every((c) => c.headers?.['x-machine-module'] === '1')).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename laptop' })).toHaveFocus());
  });

  it('a refused name turns the primary button off with the reason under the field: nothing can be signed, nothing is posted', async () => {
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename laptop' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(await screen.findByLabelText('New name'), 'server');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    expect(within(dialog).getByRole('button', { name: 'Sign and rename' })).toBeDisabled();
    expect(dialog).toHaveTextContent(/already used by machine "server"/);
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
  });

  it('signs in the page and posts exactly the registration and the documents: no passphrase leaves it; the result is one plain sentence; the list is refreshed', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename laptop' }));
    await userEvent.type(await screen.findByLabelText('New name'), 'box');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and rename to box' }));
    const dialog = await screen.findByRole('dialog', { name: 'laptop renamed to box' }, { timeout: 20_000 });
    const post = calls.find((c) => c.url === 'POST /api/modules/machine/rename');
    expect(Object.keys(post?.body as object).sort()).toEqual(['documents', 'noticeRecipients', 'signed', 'uuid']);
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain(PASSPHRASE);
    expect(within(dialog).getByText(/"laptop" is now "box"\. server has the documents waiting in the relay inbox \(no direct connection when sent/)).toBeInTheDocument();
    // Nothing needs attention: no list, no details.
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /details/i })).toBeNull();
    expect(onRefresh).toHaveBeenCalledWith('machines');
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
  }, 60_000);

  it('a partial delivery: Retry delivery is offered (no passphrase, the uuid only), the command is in the details and said once; after the retry the sentence is the delivered one', async () => {
    state.renameAnswer = { ok: true, subject: { uuid: LAPTOP.uuid, name: 'box' }, retry: RENAME_RETRY, ...delivery({ failed: true, text: { out: '', err: '[error] server (x): peer document not stored: relay down\n' }, machines: [FAILED] }) };
    state.retry = { ok: true, retry: RENAME_RETRY, ...delivery({ machines: [DELIVERED] }) };
    render(<MachinesTable rows={ROWS} onRefresh={vi.fn(async () => undefined)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename laptop' }));
    await userEvent.type(await screen.findByLabelText('New name'), 'box');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and rename to box' }));
    const dialog = await screen.findByRole('dialog', { name: 'laptop renamed to box' }, { timeout: 20_000 });
    // The raw report is folded (UX review 5): the machine line and the buttons come first.
    expect(within(dialog).queryByText(/relay down/)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Details' }));
    expect(within(dialog).getByText(/relay down/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Retry delivery' }));
    await waitFor(() => expect(within(dialog).getByText('"laptop" is now "box". server took the documents.')).toBeInTheDocument());
    const retry = calls.find((c) => c.url === 'POST /api/modules/machine/delivery-retry');
    expect(retry?.body).toEqual({ uuid: LAPTOP.uuid });
    expect(within(dialog).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
  }, 60_000);

  it('the daemon refuses at the context: the dialog says why and what to do, with Close only', async () => {
    state.renameContext = new Error('machine 2222 is revoked here: enroll it again with `machine join`');
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/revoked here: enroll it again/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
  });
});


// UX review 5 ------------------------------------------------------------------------------------------------------------------------------------------------------------

const openRename = async (name = 'laptop') => {
  await userEvent.click(screen.getByRole('button', { name: `Rename ${name}` }));
  return screen.findByRole('dialog');
};
const noShowMore = (dialog: HTMLElement): void => {
  // The Notice of dsl-ui offers "Show more" above 140 characters whether or not three lines hide anything: a text of the dialogs stays under it.
  expect(within(dialog).queryByRole('button', { name: /Show more/ })).toBeNull();
};

describe('Rename of THIS machine (decision 120)', () => {
  it('the same one-step dialog: name field, live Will be saved as, passphrase, one primary button; one plain sentence says the rename renews the trust of this machine on every peer with no expiry; the post carries no notice list', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename('desktop');
    expect(dialog).toHaveTextContent('Rename desktop?');
    // M2 (decision 130): the renewal is said plainly, with no date and no number of days, and never called "the same expiry".
    expect(dialog).toHaveTextContent('This also renews the trust of this machine on every peer, with no expiry (until you revoke it), whatever each peer held before.');
    expect(dialog).not.toHaveTextContent(/365|36500/);
    expect(dialog).not.toHaveTextContent(/same expiry|unchanged|never extends/i);
    noShowMore(dialog);
    await userEvent.type(await screen.findByLabelText('New name'), 'Main');
    expect(dialog).toHaveTextContent('Will be saved as: main (you typed "Main")');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    state.renameAnswer = { ok: true, subject: { uuid: SELF.uuid, name: 'main' }, retry: 'machine admin rename main main', ...delivery({ machines: [INBOX] }) };
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and rename to main' }));
    const done = await screen.findByRole('dialog', { name: 'desktop renamed to main' }, { timeout: 20_000 });
    expect(done).toBeInTheDocument();
    const post = calls.find((c) => c.url === 'POST /api/modules/machine/rename');
    const posted = post?.body as { uuid: string; noticeRecipients: unknown; documents: Array<{ body: { to: string; kind: string } }> };
    expect(posted.uuid).toBe(SELF.uuid);
    expect(posted.noticeRecipients).toBeNull();
    expect(posted.documents.map((d) => d.body.kind)).toEqual(['peer', 'peer']);
    expect(JSON.stringify(calls)).not.toContain(PASSPHRASE);
  }, 60_000);

  it('a name the CLI would refuse is said under the field before the passphrase', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename('desktop');
    await userEvent.type(await screen.findByLabelText('New name'), 'server');
    expect(dialog).toHaveTextContent(/already used by machine "server"/);
  });

  it('another machine dialog has no sentence about the 365 days', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    expect(dialog).not.toHaveTextContent(/365 days/);
  });
});

describe('Rename (UX review 5)', () => {
  it('the focus is in the New name field when the dialog opens (not on Cancel, not on the page)', async () => {
    render(<MachinesTable rows={ROWS} />);
    await openRename();
    await waitFor(() => expect(screen.getByLabelText('New name')).toHaveFocus());
  });

  it('shows the normalized new name before the signature, with the old one: "laptop -> box"; a typed name made valid says what it was', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    const field = await screen.findByLabelText('New name');
    await userEvent.type(field, 'box');
    expect(dialog).toHaveTextContent('Will be saved as: box');
    expect(dialog).not.toHaveTextContent('you typed');
    await userEvent.clear(field);
    await userEvent.type(field, 'My Mac_M2!');
    expect(dialog).toHaveTextContent('Will be saved as: my-mac-m2 (you typed "My Mac_M2!")');
    // The confirm button names the normalised name.
    expect(within(dialog).getByRole('button', { name: 'Sign and rename to my-mac-m2' })).toBeEnabled();
  });

  it('the live line is plain text right under the field, nothing typed: no line, the primary is enabled and says "Sign and rename"', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    const field = await screen.findByLabelText('New name');
    expect(dialog).not.toHaveTextContent('Will be saved as');
    expect(within(dialog).getByRole('button', { name: 'Sign and rename' })).toBeEnabled();
    await userEvent.type(field, 'box');
    const line = within(dialog).getByText(/^Will be saved as: /);
    expect(line.closest('[role="alert"], [role="status"]')).toBeNull();
    expect(line.className).not.toMatch(/bg-|text-success|text-danger/);
  });

  it('the field says the concrete rule; the form is one help sentence, the field, the passphrase and one primary button: no Details, no Told/Keeps working, no uuid', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await screen.findByLabelText('New name');
    expect(dialog).toHaveTextContent('Lowercase letters, digits and hyphens, at most 32 characters. Capitals become lowercase, accents are dropped, any other character becomes a hyphen.');
    expect(within(dialog).getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /details/i })).toBeNull();
    expect(dialog).not.toHaveTextContent(/Keeps working|Stops working|Told|Identity key|Registration|Serial/);
    expect(dialog.textContent).not.toContain(LAPTOP.uuid);
    expect(dialog).toHaveTextContent(/references by the old name stop working|refers? to it by the old name stop/i);
    // Exactly Cancel and one primary.
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent).filter((t) => /^(Cancel|Sign)/.test(t ?? ''))).toEqual(['Cancel', 'Sign and rename']);
  });

  it('a typed value that normalises to nothing, or to the current name, turns the primary off with the reason under the field', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    const field = await screen.findByLabelText('New name');
    await userEvent.type(field, '---');
    expect(dialog).toHaveTextContent(/no letter or digit/);
    expect(within(dialog).getByRole('button', { name: 'Sign and rename' })).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.type(field, 'Laptop');
    expect(dialog).toHaveTextContent(/nothing to change/);
    expect(within(dialog).getByRole('button', { name: 'Sign and rename' })).toBeDisabled();
    expect(dialog).not.toHaveTextContent('Will be saved as');
  });

  it('says the 32 characters cap instead of cutting silently', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await userEvent.type(await screen.findByLabelText('New name'), 'a-machine-name-that-is-far-longer-than-thirty-two-characters');
    expect(dialog).toHaveTextContent('Will be saved as: a-machine-name-that-is-far-longe');
    expect(dialog).toHaveTextContent('A name has at most 32 characters: the end of what you typed was cut.');
  });

  it('an empty name and an empty passphrase are both said at once, nothing is posted, and the focus goes to the name', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await screen.findByLabelText('New name');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and rename' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Type the new name first.');
    expect(alert).toHaveTextContent('Enter the admin passphrase to sign.');
    expect(alert).toHaveTextContent('Nothing was signed.');
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
    await waitFor(() => expect(screen.getByLabelText('New name')).toHaveFocus());
  });

  it('a valid name and an empty passphrase: the passphrase is the only problem and has the focus (as before)', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await userEvent.type(await screen.findByLabelText('New name'), 'box');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and rename to box' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Enter the admin passphrase to sign. Nothing was signed.');
    expect(alert).not.toHaveTextContent(/Type the new name/);
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toHaveFocus());
  });

  it('a conflict names the machine and never ends with a truncated uuid', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await userEvent.type(await screen.findByLabelText('New name'), 'server');
    expect(dialog.textContent).toMatch(/already used by machine "server": pick another name/);
    expect(dialog.textContent).not.toMatch(/\([0-9a-f]{8}\)/);
  });

  it('the page says why the same name twice is the terminal command: the documents are sent again, nothing is renamed; Retry delivery is the primary action and the command is in the folded details', async () => {
    state.renameAnswer = { ok: true, subject: { uuid: LAPTOP.uuid, name: 'box' }, retry: RENAME_RETRY, ...delivery({ failed: true, text: { out: '', err: '[error] server (x): peer document not stored: relay down\n' }, machines: [FAILED] }) };
    render(<MachinesTable rows={ROWS} onRefresh={vi.fn(async () => undefined)} />);
    await openRename();
    await userEvent.type(await screen.findByLabelText('New name'), 'box');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and rename to box' }));
    const dialog = await screen.findByRole('dialog', { name: 'laptop renamed to box' }, { timeout: 20_000 });
    expect(within(dialog).getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Details' }));
    expect(within(dialog).getByText(RENAME_RETRY)).toBeInTheDocument();
    expect(dialog).toHaveTextContent(/the same name twice is how .*machine admin rename.* sends the documents again; nothing is renamed/);
    expect(dialog).toHaveTextContent(/If Retry delivery says the daemon holds nothing to send [(]it restarted[)], run this on this machine, in a terminal/);
  }, 60_000);


  const renamed = (name: string) => [ROWS[0]!, { ...ROWS[1]!, name }, ROWS[2]!];
  const renameLaptopToBox = async () => {
    await openRename();
    await userEvent.type(await screen.findByLabelText('New name'), 'box');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and rename to box' }));
    return screen.findByRole('dialog', { name: 'laptop renamed to box' }, { timeout: 20_000 });
  };

  it('after a successful rename the list has already reloaded when Close is pressed: the focus goes to the button of the renamed row, not to the page', async () => {
    let rerenderTable: (name: string) => void = () => undefined;
    // The page reloads its list as soon as the daemon answered, behind the dialog.
    const onRefresh = vi.fn(async () => rerenderTable('box'));
    const { rerender } = render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    rerenderTable = (name) => rerender(<MachinesTable rows={renamed(name)} onRefresh={onRefresh} />);
    const dialog = await renameLaptopToBox();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename box' })).toHaveFocus());
  }, 60_000);

  it('after a successful rename the list reloads only after Close: the focus rests on the row button and follows the new name, never falls to the page', async () => {
    const onRefresh = vi.fn(async () => undefined);
    const { rerender } = render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    const dialog = await renameLaptopToBox();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename laptop' })).toHaveFocus());
    rerender(<MachinesTable rows={renamed('box')} onRefresh={onRefresh} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename box' })).toHaveFocus());
  }, 60_000);

  it('the Rename dialog texts fit a Notice without "Show more"', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openRename();
    await screen.findByLabelText('New name');
    noShowMore(dialog);
  });
});


// Aliases of a machine (UX review 7): one form (help sentence, one alias field, passphrase, [Close] [Save alias]), the aliases of THAT machine as a plain list with a Remove each
// (a small dialog that holds the passphrase), the shared result skeleton, Close only.
describe('Aliases of a machine (UX review 7)', () => {
  const LAP_ALIAS = [{ alias: 'lap', uuid: LAPTOP.uuid }, { alias: 'srv', uuid: SERVER.uuid }];
  const openAliases = async (row = 'laptop') => {
    await userEvent.click(screen.getByRole('button', { name: `Aliases ${row}` }));
    return screen.findByRole('dialog', { name: `Aliases of ${row}` });
  };
  const typeAlias = async (dialog: HTMLElement, value: string) => {
    await userEvent.type(await within(dialog).findByLabelText('Alias'), value);
  };
  const saveButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Save alias' });

  it('the form: title with the machine, one help sentence naming it, NO target dropdown, NO counter, the passphrase present from the first render, [Close] [Save alias] with Save off', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    expect(elevate).toHaveBeenCalledTimes(1);
    await within(dialog).findByLabelText('Alias');
    expect(within(dialog).getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Points to')).toBeNull();
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(dialog).toHaveTextContent(/means laptop on every machine/);
    expect(dialog).not.toHaveTextContent(/of the 64 aliases/);
    expect(dialog).toHaveTextContent('Lowercase letters, digits and hyphens, at most 32 characters. Capitals become lowercase, accents are dropped, any other character becomes a hyphen.');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(saveButton(dialog)).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: /details/i })).toBeNull();
    noShowMore(dialog);
  });

  it('a machine without alias: "No network alias yet: add one below." is a normal help line (small text), not heading size', async () => {
    state.aliasesContext = aliasesContext({ current: listOf([{ alias: 'srv', uuid: SERVER.uuid }]) });
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    const line = await within(dialog).findByText('No network alias yet: add one below.');
    expect(line.className).toMatch(/text-sm/);
    expect(within(dialog).queryByRole('list')).toBeNull();
  });

  it('lists only the aliases of THIS machine, plain, with a Remove each (the aliases of the other machines are not listed)', async () => {
    state.aliasesContext = aliasesContext({ current: listOf(LAP_ALIAS) });
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    const list = await within(dialog).findByRole('list', { name: 'Aliases of laptop' });
    expect(within(list).getByText('lap')).toBeInTheDocument();
    expect(within(list).queryByText('srv')).toBeNull();
    expect(within(list).getByRole('button', { name: 'Remove alias lap' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('No network alias yet');
  });

  it('the live line: "Will be saved as: <normalised>" with what was typed when it differs; Save alias is on only for a valid new alias', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'My Box!');
    expect(dialog).toHaveTextContent('Will be saved as: my-box (you typed "My Box!")');
    expect(saveButton(dialog)).toBeEnabled();
  });

  it('a refused alias (a machine name) is said under the field, Save is off, nothing is posted', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'server');
    expect(dialog).toHaveTextContent(/already the name of machine "server"/);
    expect(dialog).not.toHaveTextContent('Will be saved as');
    expect(saveButton(dialog)).toBeDisabled();
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
  });

  it('an alias that already points to this machine: said under the field, Save is off; one that points to another machine names it without a truncated uuid', async () => {
    state.aliasesContext = aliasesContext({ current: listOf([{ alias: 'box', uuid: SERVER.uuid }, { alias: 'lap', uuid: LAPTOP.uuid }]) });
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    const field = await within(dialog).findByLabelText('Alias');
    await userEvent.type(field, 'lap');
    expect(dialog).toHaveTextContent(/already points to laptop: nothing to change/);
    expect(saveButton(dialog)).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.type(field, 'box');
    const refusal = within(dialog).getByText(/already points to machine/).textContent ?? '';
    expect(refusal).toContain('already points to machine "server"');
    expect(refusal).not.toMatch(/\([0-9a-f]{8}\)/);
    expect(saveButton(dialog)).toBeDisabled();
  });

  it('at the limit: the error under the field says the 64, there is no counter anywhere', async () => {
    const full = Array.from({ length: 64 }, (_v, i) => ({ alias: `a${String(i + 1).padStart(2, "0")}`, uuid: SERVER.uuid }));
    state.aliasesContext = aliasesContext({ current: listOf(full) });
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'box');
    expect(dialog).toHaveTextContent(/limit is 64/);
    expect(dialog).not.toHaveTextContent(/of the 64/);
    expect(saveButton(dialog)).toBeDisabled();
  });


  it('saves in ONE step: alias and passphrase in the same form, one signature, the whole list and the documents are posted, the result is the shared skeleton with Close only', async () => {
    render(<MachinesTable rows={ROWS} onRefresh={vi.fn(async () => undefined)} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'box');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    await userEvent.click(saveButton(dialog));
    const result = await screen.findByRole('dialog', { name: 'Network alias box set' }, { timeout: 20_000 });
    const posts = calls.filter((c) => c.url === 'POST /api/modules/machine/aliases');
    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0]?.body as object).sort()).toEqual(['documents', 'signed']);
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain(PASSPHRASE);
    expect(within(result).getByText(/Network alias "box" now points to "laptop"\. server has the documents waiting in the relay inbox/)).toBeInTheDocument();
    expect(within(result).queryByRole('button', { name: /Back to the aliases/ })).toBeNull();
    expect(within(result).queryByLabelText('Admin passphrase')).toBeNull();
    await userEvent.click(within(result).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 60_000);

  it('a wrong passphrase: said with the fix, the form stays (alias kept, passphrase field emptied and focused), nothing posted', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'box');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), 'not the passphrase');
    await userEvent.click(saveButton(dialog));
    const alert = await within(dialog).findByRole('alert', undefined, { timeout: 20_000 });
    expect(alert).toHaveTextContent(/Nothing was signed\. Retype the passphrase/);
    expect(within(dialog).getByLabelText('Alias')).toHaveValue('box');
    expect(within(dialog).getByLabelText('Admin passphrase')).toHaveValue('');
    await waitFor(() => expect(within(dialog).getByLabelText('Admin passphrase')).toHaveFocus());
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
  }, 60_000);

  it('an empty passphrase on a valid alias: said, nothing signed', async () => {
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'box');
    await userEvent.click(saveButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter the admin passphrase to sign. Nothing was signed.');
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
  });

  it('Remove opens a SMALL dialog with the passphrase in it (one step, "Sign and remove"); its own result; Cancel goes back to the form without signing', async () => {
    state.aliasesContext = aliasesContext({ current: listOf(LAP_ALIAS) });
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Remove alias lap' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove alias lap?' });
    expect(within(confirm).getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(within(confirm).queryByLabelText('Alias')).toBeNull();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: 'Aliases of laptop' })).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove alias lap' }));
    const again = await screen.findByRole('dialog', { name: 'Remove alias lap?' });
    await userEvent.type(within(again).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(within(again).getByRole('button', { name: 'Sign and remove' }));
    const result = await screen.findByRole('dialog', { name: 'Network alias lap removed' }, { timeout: 20_000 });
    const post = calls.find((c) => c.url === 'POST /api/modules/machine/aliases');
    expect((post?.body as { signed: { body: { entries: Array<{ alias: string }> } } }).signed.body.entries.map((e) => e.alias)).toEqual(['srv']);
    expect(within(result).queryByRole('button', { name: /Back to the aliases/ })).toBeNull();
  }, 60_000);

  it('a partial delivery: the attention line, Retry delivery without the passphrase through the reserved uuid, then the delivered sentence', async () => {
    state.aliasesAnswer = { ok: true, serial: NOW, entries: [], changed: true, retry: ALIASES_RETRY, ...delivery({ failed: true, text: { out: '', err: '[error] server (x): peer document not stored: relay down\n' }, machines: [FAILED] }) };
    state.retry = { ok: true, retry: ALIASES_RETRY, ...delivery({ machines: [DELIVERED] }) };
    render(<MachinesTable rows={ROWS} />);
    const dialog = await openAliases('laptop');
    await typeAlias(dialog, 'box');
    await userEvent.type(within(dialog).getByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(saveButton(dialog));
    const result = await screen.findByRole('dialog', { name: 'Network alias box set' }, { timeout: 20_000 });
    expect(within(result).getByRole('list', { name: 'Machines that need attention' })).toHaveTextContent('server');
    await userEvent.click(within(result).getByRole('button', { name: 'Retry delivery' }));
    await waitFor(() => expect(within(result).getByText('Network alias "box" now points to "laptop". server took the documents.')).toBeInTheDocument());
    expect(calls.find((c) => c.url === 'POST /api/modules/machine/delivery-retry')?.body).toEqual({ uuid: ALIASES_SUBJECT_UUID });
  }, 60_000);

  it('a daemon that refuses the context says why, with Close only; the focus goes back to the Aliases button', async () => {
    state.aliasesContext = new Error('this machine has no admin key: run this page on the admin machine');
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Aliases laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/no admin key/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aliases laptop' })).toHaveFocus());
  });
});
