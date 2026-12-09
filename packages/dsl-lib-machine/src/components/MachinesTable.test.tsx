import { encryptAdminKey, generateSigningKeyPair, keyId, signRegistration as coreSignRegistration, type RegistrationBody } from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MachinesTable, type MachineTableRow } from './MachinesTable.js';
import { getByVisibleText, hoverTip, makeEveryTextLookCut, visibleText } from '../testTooltip.js';

// The Machines page as a user drives it: the table with Revoke on each trusted peer, the dialog of the revocation (PIN, passphrase typed now, signed in the page), the
// result. The app-core shell is a stub on globalThis (the contract of @wadeck-app/app-core-sdk/shell); the module backend is a recording fake.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE, { hint: 'the street of my first school' }));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SELF = { uuid: uuid(1), name: 'desktop' };
const LAPTOP = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const SERVER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };

const ROWS: MachineTableRow[] = [
  { uuid: SELF.uuid, name: SELF.name, self: true, role: 'this machine', aliasesText: '', reachable: 'this machine', receivesNotices: 'yes', listHeldText: '' },
  { uuid: LAPTOP.uuid, name: LAPTOP.name, self: false, role: 'peer', aliasesText: 'lap', reachable: 'direct', receivesNotices: 'no', listHeldText: '' },
  { uuid: SERVER.uuid, name: SERVER.name, self: false, role: 'peer', aliasesText: '', reachable: 'unknown', receivesNotices: 'no', listHeldText: '' },
];

const registration = (m: { uuid: string; name: string; identity: { publicKey: string } }) => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};

const RETRY = `machine admin distribute ${LAPTOP.uuid}`;
const answers: { context: unknown; revoke: unknown; retry: unknown } = { context: undefined, revoke: undefined, retry: undefined };
const contextOk = () => ({
  ok: true,
  adminMachine: SELF,
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  revoked: { uuid: LAPTOP.uuid, name: 'laptop', serial: NOW - 100, keyId: keyId(LAPTOP.identity.publicKey) },
  held: { entries: [], version: 0 },
  recipients: [registration(SERVER)],
  noticeRecipients: null,
});
const revokeOk = (over: Record<string, unknown> = {}) => ({
  ok: true,
  revoked: { uuid: LAPTOP.uuid, name: 'laptop' },
  failed: false,
  report: {},
  text: { out: '[ok] 2 document(s) stored by the relay for 1 machine(s)\n', err: '' },
  machines: [{ uuid: SERVER.uuid, name: 'server', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' }],
  retry: RETRY,
  ...over,
});

interface Call { url: string; body: unknown; headers: Record<string, string> | undefined }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  calls = [];
  answers.context = contextOk();
  answers.revoke = revokeOk();
  answers.retry = undefined;
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown, headers?: Record<string, string>) => {
    calls.push({ url, body, headers });
    if (url === `GET /api/modules/machine/revoke-context/${LAPTOP.uuid}`) {
      if (answers.context instanceof Error) throw answers.context;
      return answers.context;
    }
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/revoke') {
      if (answers.revoke instanceof Error) throw answers.revoke;
      return answers.revoke;
    }
    if (url === 'POST /api/modules/machine/delivery-retry') {
      if (answers.retry instanceof Error) throw answers.retry;
      if (answers.retry === undefined) throw new Error('unexpected call POST /delivery-retry');
      return answers.retry;
    }
    throw new Error(`unexpected call ${url}`);
  };
  elevate = vi.fn(async () => undefined);
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const tableRow = (name: string): HTMLElement => getByVisibleText(name, screen.getByRole('table')).closest('tr') as HTMLElement;

describe('the table', () => {
  it('Revoke is offered on each trusted peer, never on this machine', () => {
    render(<MachinesTable rows={ROWS} />);
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Revoke laptop' })).toBeInTheDocument();
    expect(within(tableRow('server')).getByRole('button', { name: 'Revoke server' })).toBeInTheDocument();
    expect(within(tableRow('desktop')).queryByRole('button', { name: /^Revoke/ })).toBeNull();
  });

  it('keeps five columns so the Revoke button is reachable at 1024 px without scrolling sideways (name, aliases, allow list, reachable, the action; the role is next to the name and in the details): the UUID, "Receives notices" and "Notice list held" are in the row details', async () => {
    render(<MachinesTable rows={ROWS} />);
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Name', 'Aliases', 'Allow list', 'Reachable']));
    expect(headers).not.toContain('UUID');
    expect(headers).not.toContain('Receives notices');
    expect(headers).not.toContain('Notice list held');
    expect(headers).not.toContain('Role');
    expect(headers.filter((h) => h !== '')).toHaveLength(4);
    expect(within(tableRow('desktop')).getByText('(this)')).toBeInTheDocument();
    expect(within(tableRow('laptop')).queryByText('(this)')).toBeNull();
    expect(within(tableRow('laptop')).queryByText(LAPTOP.uuid)).toBeNull();
    await userEvent.click(within(tableRow('laptop')).getByRole('button', { name: /expand row/i }));
    expect(screen.getByText(new RegExp(LAPTOP.uuid))).toBeInTheDocument();
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Revoke laptop' }).closest('td')?.className).toMatch(/whitespace-nowrap/);
  });

  it('the Allow list column is one short nowrap value per row, and the details say what it means and where it comes from (decisions 135 to 137)', async () => {
    const rows: MachineTableRow[] = [
      { ...ROWS[0]!, allowList: 'local', allowListText: 'local (this machine manages its own allow list)' },
      { ...ROWS[1]!, allowList: 'not reported', allowListText: 'not reported: this machine does not publish its allow list type yet' },
    ];
    render(<MachinesTable rows={rows} />);
    const header = within(screen.getByRole('table')).getAllByRole('columnheader').find((h) => h.textContent === 'Allow list');
    expect(header).toBeDefined();
    expect(within(tableRow('desktop')).getByText('local').closest('td')?.className).toMatch(/whitespace-nowrap/);
    expect(within(tableRow('laptop')).getByText('not reported')).toBeInTheDocument();
    await userEvent.click(within(tableRow('laptop')).getByRole('button', { name: /expand row/i }));
    expect(document.body.textContent).toMatch(/allow list: not reported: this machine does not publish its allow list type yet/);
  });

  it('the Allow list and Reachable values are Badges, the whole sentence is their tooltip (#258)', async () => {
    const rows: MachineTableRow[] = [{ ...ROWS[1]!, allowList: 'admin', allowListText: 'admin (the allow list is signed by the admin)', reachable: 'direct now (12 ms, checked 3 s ago)', reachableState: 'direct' }];
    render(<MachinesTable rows={rows} />);
    const admin = within(tableRow('laptop')).getByText('admin');
    expect(admin.className).toMatch(/rounded/);
    expect(await hoverTip(admin)).toBe('admin (the allow list is signed by the admin)');
    // With the state of the probe the badge says the state in one word; the sentence (ms, age) is its tooltip.
    const reach = within(tableRow('laptop')).getByText('direct');
    expect(reach.className).toMatch(/rounded/);
    expect(await hoverTip(reach)).toBe('direct now (12 ms, checked 3 s ago)');
  });

  it('a row without the field (an older module) says "not reported", never an empty cell that reads as admin', () => {
    render(<MachinesTable rows={[ROWS[1]!]} />);
    expect(within(tableRow('laptop')).getByText('not reported')).toBeInTheDocument();
  });

  it('the columns moved out of the table are in the row details, with their value', async () => {
    render(<MachinesTable rows={[{ ...ROWS[0]!, receivesNotices: 'yes', listHeldText: 'holds the list' }]} />);
    await userEvent.click(screen.getByRole('button', { name: /expand row/i }));
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/receives notices: yes/);
    expect(text).toMatch(/notice list held: holds the list/);
  });

  it('a value that is empty is not listed in the row details (no "notice list held: " with nothing after it)', async () => {
    render(<MachinesTable rows={[ROWS[1]!]} />);
    await userEvent.click(screen.getByRole('button', { name: /expand row/i }));
    expect(document.body.textContent).not.toMatch(/notice list held/);
    expect(document.body.textContent).toMatch(/receives notices: no/);
  });

  it('says so when no machine is known', () => {
    render(<MachinesTable rows={[]} emptyMessage="No machine" />);
    expect(screen.getByText('No machine')).toBeInTheDocument();
  });
});

describe('Revoke', () => {
  it('the confirm button of a revocation is the DANGER button, not the primary orange (UX review 6, 5), and says "Sign and revoke"', async () => {
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    const confirm = await screen.findByRole('button', { name: 'Sign and revoke' });
    expect(confirm.className).toMatch(/(^| )bg-danger( |$)/);
  });

  it('opens the confirmation of that row (PIN first, module header on every call): one help sentence, the passphrase field from the first render with the key hint as help text, no Details; Cancel signs nothing', async () => {
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Revoke laptop?');
    expect(elevate).toHaveBeenCalledTimes(1);
    const field = await screen.findByLabelText('Admin passphrase');
    expect(dialog).toHaveTextContent(/Revokes laptop: this machine stops trusting it now, and server will be told/);
    // No Details: the uuid, the key and the serial are shown nowhere else in the dialog (the confirmation is one sentence and the passphrase).
    expect(within(dialog).queryByRole('button', { name: /details/i })).toBeNull();
    expect(dialog.textContent).not.toContain(LAPTOP.uuid);
    expect(dialog.querySelectorAll('p')).toHaveLength(1);
    // The hint is the standard help text of the field (under it, described by it), never a custom box.
    expect(document.getElementById(field.getAttribute('aria-describedby') ?? 'none')).toHaveTextContent('Hint: the street of my first school');
    // Asked at every revocation: no "Keep unlocked for".
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
    expect(calls.every((c) => c.headers?.['x-machine-module'] === '1')).toBe(true);
  });

  it('signs in the page and posts exactly the list and the documents: no passphrase or key leaves it; the result is one plain sentence, no list and no details; the list is refreshed', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    const field = await screen.findByLabelText('Admin passphrase');
    await userEvent.type(field, PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    const dialog = await screen.findByRole('dialog', { name: 'laptop revoked' }, { timeout: 20_000 });
    const post = calls.find((c) => c.url === 'POST /api/modules/machine/revoke');
    expect(Object.keys(post?.body as object).sort()).toEqual(['documents', 'noticeRecipients', 'signed', 'uuid']);
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain(PASSPHRASE);
    // One plain sentence: the machine whose documents wait in the relay inbox is named in it, not listed; nothing needs attention, so no list and no details.
    expect(within(dialog).getByText(/server has the documents waiting in the relay inbox \(no direct connection when sent/)).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/offline|when it is back/i);
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /details/i })).toBeNull();
    expect(within(dialog).queryByText(/stored by the relay for 1 machine/)).toBeNull();
    // The list catches up with the daemon: the machine leaves the trusted ones.
    expect(onRefresh).toHaveBeenCalledWith('machines');
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
  }, 60_000);

  const partial = () => revokeOk({
    failed: true,
    text: { out: '', err: `[error] server (x): revocation document not stored: relay down\n[warn] the revocation stands: nothing was undone. Run \`${RETRY}\`\n` },
    machines: [{ uuid: SERVER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`${RETRY}\`` }],
  });
  const revokeAndSign = async () => {
    render(<MachinesTable rows={ROWS} onRefresh={vi.fn(async () => undefined)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    return screen.findByRole('dialog', { name: 'laptop revoked' }, { timeout: 20_000 });
  };

  it('a partial delivery: ONE danger Notice, the machine and what to do in one line (no command), the report is folded, Retry delivery is offered, the command is in the details and said once', async () => {
    answers.revoke = partial();
    const dialog = await revokeAndSign();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('No machine took the documents; server did not get the documents.');
    expect(within(dialog).getByRole('listitem')).toHaveTextContent('server: was not told: documents not stored. Use "Retry delivery".');
    expect(within(dialog).queryByText(/relay down/)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Details' }));
    expect(within(dialog).getByText(/relay down/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    // Said ONCE, in the details only (the raw report holds it between backticks in a pre, the terminal section is the one element).
    expect(within(dialog).getAllByText(RETRY)).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
  }, 60_000);

  it('Retry delivery sends the uuid ONLY to the daemon route (no passphrase, no key read again) and shows the new report', async () => {
    answers.revoke = partial();
    answers.retry = revokeOk({ machines: [{ uuid: SERVER.uuid, name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' }] });
    const dialog = await revokeAndSign();
    const before = calls.length;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Retry delivery' }));
    expect(await within(dialog).findByText('server took the documents.')).toBeInTheDocument();
    expect(calls.slice(before)).toEqual([{ url: 'POST /api/modules/machine/delivery-retry', body: { uuid: LAPTOP.uuid }, headers: { 'x-machine-module': '1' } }]);
    expect(within(dialog).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
  }, 60_000);

  it('a wrong passphrase is an alert in the dialog, nothing is posted, the dialog stays for another try and the list is not refreshed', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), 'not the passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    expect(await screen.findByRole('alert', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.getByLabelText('Admin passphrase')).toHaveValue('');
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
  }, 60_000);

  it('an empty passphrase is refused in the dialog before anything is signed', async () => {
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await screen.findByLabelText('Admin passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter the admin passphrase/);
    expect(calls.some((c) => c.url.startsWith('POST') && !c.url.endsWith('/admin-action-failed'))).toBe(false);
  });

  it('a refusal of the daemon is the alert, as it is worded; the dialog stays, the list is not refreshed', async () => {
    answers.revoke = new Error('another revocation was installed since the page read it: reload the page and revoke again. Nothing was installed');
    const onRefresh = vi.fn(async () => undefined);
    render(<MachinesTable rows={ROWS} onRefresh={onRefresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    expect(await screen.findByRole('alert', {}, { timeout: 20_000 })).toHaveTextContent(/reload the page and revoke again/);
    expect(onRefresh).not.toHaveBeenCalled();
  }, 60_000);

  it('a machine that cannot be revoked here (no admin key on this machine) is said in the dialog with the fix, no passphrase is asked, only Close', async () => {
    answers.context = new Error('this machine has no admin key: run this page on the machine that holds it');
    render(<MachinesTable rows={ROWS} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no admin key/);
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with no other machine to tell the dialog says so and the result is one line', async () => {
    answers.context = { ...contextOk(), recipients: [] };
    answers.revoke = revokeOk({ machines: [], text: { out: '[ok] no other peer to inform\n', err: '' } });
    render(<MachinesTable rows={ROWS} onRefresh={vi.fn(async () => undefined)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    expect(screen.getByRole('dialog')).toHaveTextContent(/no other machine to tell/);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and revoke' }));
    const dialog = await screen.findByRole('dialog', { name: 'laptop revoked' }, { timeout: 20_000 });
    expect(within(dialog).getByText('No other machine to tell.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('list', { name: 'Machines told' })).toBeNull();
  }, 60_000);
});

describe('long names and aliases never hide Revoke (UX review 4, a; UX review 6, 1)', () => {
  const LONG_NAME = 'thinkcentre-workstation-office-2nd-floor-building-B-with-a-very-long-hostname-example';
  const LONG_ALIAS = 'alias-'.repeat(10);
  const LONG_ALIASES = `tc, ${LONG_ALIAS}, ${LONG_ALIAS}-2, second-floor-machine`;
  const ROW: MachineTableRow = { ...ROWS[2]!, name: LONG_NAME, aliasesText: LONG_ALIASES, reachable: 'directly reachable' };

  it('the alias of these tests is 60 characters', () => {
    expect(LONG_ALIAS).toHaveLength(60);
  });

  it('the name is one line cut at a fixed width with the whole text as tooltip; the whole text is in the row details; Revoke stays in the row', async () => {
    // jsdom measures nothing: the dsl-ui Text tooltip opens only when the text is cut, so every text looks cut in this test.
    onTestFinished(makeEveryTextLookCut());
    render(<MachinesTable rows={[ROWS[0]!, ROW]} />);
    const row = tableRow(LONG_NAME);
    const cell = getByVisibleText(LONG_NAME, row);
    expect(cell.className).toMatch(/ truncate |^truncate | truncate$/);
    expect(cell.className).toContain('max-w-[128px]');
    expect(await hoverTip(cell)).toBe(LONG_NAME);
    expect(within(row).getByRole('button', { name: `Revoke ${LONG_NAME}` }).closest('td')?.className).toMatch(/whitespace-nowrap/);
    await userEvent.click(within(row).getByRole('button', { name: /expand row/i }));
    expect(screen.getByText(new RegExp(`name: ${LONG_NAME}`))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`aliases: tc, ${LONG_ALIAS}`))).toBeInTheDocument();
  });

  it('the Aliases cell shows the FIRST alias (cut at a fixed width) with "+N" for the others; the tooltip is the whole list, the whole list is in the row details', async () => {
    // jsdom measures nothing: the dsl-ui Text tooltip opens only when the text is cut, so every text looks cut in this test.
    onTestFinished(makeEveryTextLookCut());
    render(<MachinesTable rows={[ROWS[0]!, ROW]} />);
    const row = tableRow(LONG_NAME);
    const first = getByVisibleText('tc', row);
    expect(first.className).toMatch(/ truncate |^truncate | truncate$/);
    expect(first.className).toContain('max-w-[96px]');
    expect(within(row).getByText('+3')).toBeInTheDocument();
    expect(within(row).queryByText(new RegExp(LONG_ALIAS))).toBeNull();
    expect(await hoverTip(within(row).getByText('+3'))).toContain(LONG_ALIASES);
    await userEvent.click(within(row).getByRole('button', { name: /expand row/i }));
    expect(screen.getByText(/second-floor-machine/)).toBeInTheDocument();
  });


  it('an alias is plain: no mark, the tooltip is the text', async () => {
    // jsdom measures nothing: the dsl-ui Text tooltip opens only when the text is cut, so every text looks cut in this test.
    onTestFinished(makeEveryTextLookCut());
    render(<MachinesTable rows={[ROWS[0]!, { ...ROWS[1]!, aliasesText: 'box' }]} />);
    const plain = getByVisibleText('box', tableRow('laptop'));
    expect(await hoverTip(plain)).toBe('box');
    expect(screen.queryByText(/this machine only/)).toBeNull();
  });
  it('a first alias of 60 characters is cut too: the cell never takes more than its width', () => {
    render(<MachinesTable rows={[ROWS[0]!, { ...ROW, aliasesText: `${LONG_ALIAS}, other` }]} />);
    const first = getByVisibleText(LONG_ALIAS, tableRow(LONG_NAME));
    expect(first.className).toMatch(/ truncate |^truncate | truncate$/);
    expect(first.className).toContain('max-w-[96px]');
    expect(within(tableRow(LONG_NAME)).getByText('+1')).toBeInTheDocument();
  });

  it('the Aliases cell is nowrap and a single alias has no "+N"', () => {
    render(<MachinesTable rows={[ROWS[0]!, ROWS[1]!]} />);
    const cell = within(tableRow('laptop')).getByText('lap').closest('td') as HTMLElement;
    expect(cell.className).toMatch(/whitespace-nowrap/);
    expect(within(tableRow('laptop')).queryByText(/^[+][0-9]/)).toBeNull();
  });

  it('the Reachable headline is one Badge (no 3-line "not / reachable / now"): nowrap, the whole text as its tooltip; the actions column is nowrap too', async () => {
    render(<MachinesTable rows={[ROWS[0]!, ROW]} />);
    const text = getByVisibleText('directly reachable', tableRow(LONG_NAME));
    expect(text.className).toMatch(/rounded/);
    expect(text.closest('td')?.className).toMatch(/whitespace-nowrap/);
    expect(await hoverTip(text)).toBe('directly reachable');
  });

  it('a machine with no alias has no empty "aliases:" line in the row details', async () => {
    render(<MachinesTable rows={[ROWS[2]!]} />);
    await userEvent.click(screen.getByRole('button', { name: /expand row/i }));
    expect(document.body.textContent).not.toMatch(/aliases:/);
  });
});

describe('the Reachable column and the failed load (UX review)', () => {
  const ROW: MachineTableRow = { ...ROWS[2]!, reachable: 'not reachable now: documents go through the relay inbox' };

  it('the Reachable cell is a short headline on one line; the whole sentence is in the row details', async () => {
    render(<MachinesTable rows={[ROWS[0]!, ROW]} />);
    const cell = within(tableRow('server')).getByText('not reachable now').closest('td') as HTMLElement;
    expect(cell.className).toMatch(/whitespace-nowrap/);
    // What is seen: the sr-only copy of the Badge tooltip holds the whole sentence on purpose.
    expect(visibleText(cell)).not.toContain('relay inbox');
    await userEvent.click(within(tableRow('server')).getByRole('button', { name: /expand row/i }));
    expect(getByVisibleText(/documents go through the relay inbox/)).toBeInTheDocument();
  });

  it('a failed load is ONE alert above the table, and the empty text is NOT shown', () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<MachinesTable rows={[]} emptyMessage="No machine" sourceErrors={{ machines: { message: 'the relay is unreachable at https://r.example (fetch failed): check the network', status: 502 } }} onRefresh={onRefresh} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the machines: the relay is unreachable at https://r.example. Check the network.');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No machine')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('the focus after a dialog closes (UX review 4, b)', () => {
  it('Escape on the Revoke dialog gives the focus back to the Revoke button of the row, not to the page body', async () => {
    const user = userEvent.setup();
    render(<MachinesTable rows={ROWS} />);
    await user.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revoke laptop' })).toHaveFocus());
  });

  it('a revocation that removes the row leaves the focus on the list, never on the page body', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MachinesTable rows={ROWS} />);
    await user.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    rerender(<MachinesTable rows={[ROWS[0]!, ROWS[2]!]} />);
    await waitFor(() => expect(screen.getByTestId('machines-root')).toContainElement(document.activeElement as HTMLElement));
  });
});
