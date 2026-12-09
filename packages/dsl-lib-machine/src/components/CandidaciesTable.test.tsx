import {
  candidacyCode,
  encryptAdminKey,
  generateSigningKeyPair,
  keyId,
  newCandidacyRandom,
  signRegistration as coreSignRegistration,
  type RegistrationBody,
} from '@wadeck-app/machine-core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { TimelineStep } from '@wadeck-app/dsl-ui';
import { CandidaciesTable, type CandidacyTableRow } from './CandidaciesTable.js';
import { getByVisibleText, hoverTip, makeEveryTextLookCut, visibleText } from '../testTooltip.js';

// The Candidacies page as a user drives it: the table with Approve and Reject on each pending row, the INLINE panel of the approval (never a dialog over the timeline), the timeline
// that advances only on what the page proves. The app-core shell is a stub on globalThis (the contract of @wadeck-app/app-core-sdk/shell); the module backend is a recording fake.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const A = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair(), random: newCandidacyRandom() };
const B = { uuid: uuid(4), name: 'phone', identity: generateSigningKeyPair(), random: newCandidacyRandom() };

const rowOf = (id: string, m: typeof A, over: Partial<CandidacyTableRow> = {}): CandidacyTableRow => ({
  id,
  name: m.name,
  hostname: `${m.name.toUpperCase()}-HOST`,
  uuid: m.uuid,
  observedIp: '203.0.113.7',
  identityPublicKey: m.identity.publicKey,
  random: m.random,
  code: candidacyCode(m.identity.publicKey, m.random),
  rebind: false,
  problems: [],
  ageText: '30 s',
  statusText: 'Pending',
  bindingText: `- name: ${m.name}\n- uuid: ${m.uuid}`,
  canDecide: true,
  canApprove: true,
  ...over,
});

const TIMELINE: TimelineStep[] = [
  { id: 'received', title: 'Candidacy received', status: 'done', info: 'a' },
  { id: 'checked', title: 'Details checked', status: 'current', info: 'b' },
  { id: 'signed', title: 'Passphrase and signature', status: 'todo', info: 'c' },
  { id: 'distributed', title: 'Documents distributed', status: 'todo', info: 'e' },
  { id: 'final-code', title: 'Security code compared', status: 'todo', info: 'd' },
];

interface Call { url: string; body: unknown; headers: Record<string, string> | undefined }
let calls: Call[];

beforeEach(() => {
  calls = [];
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown, headers?: Record<string, string>) => {
    calls.push({ url, body, headers });
    if (url === `GET /api/modules/machine/approve-context/${A.uuid}`) {
      const body: RegistrationBody = { v: 1, uuid: uuid(3), name: 'server', identityPublicKey: generateSigningKeyPair().publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
      return { ok: true, adminMachine: { uuid: ADMIN_MACHINE.uuid, name: ADMIN_MACHINE.name, identityPublicKey: ADMIN_MACHINE.identity.publicKey }, adminPublicKey: admin.publicKey, adminKeyId: keyId(admin.publicKey), candidate: { trusted: false }, others: [coreSignRegistration(body, admin.privateKeyPkcs8)], noticeRecipients: null, aliases: null };
    }
    if (url === 'GET /api/modules/machine/admin-key') return { file: keyFile };
    if (url === 'POST /api/modules/machine/candidacies/c1/approve') return { ok: true, id: 'c1', message: 'Candidacy c1 approved' };
    if (url === 'POST /api/modules/machine/approve-distribute') return { ok: true, failed: false, report: {}, text: { out: '[ok] 2 document(s) stored by the relay for 1 machine(s)\n', err: '' }, machines: [{ uuid: uuid(3), name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' }, { uuid: A.uuid, name: 'laptop', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do' }], retry: 'x' };
    if (url === 'POST /api/modules/machine/approval-codes') return { ok: true };
    throw new Error(`unexpected call ${url}`);
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const tableRow = (name: string): HTMLElement => getByVisibleText(name, screen.getByRole('table')).closest('tr') as HTMLElement;
// The timeline of the PAGE.
const statusOf = (title: string): string | null => screen.getAllByText(title)[0]?.closest('li')?.getAttribute('data-status') ?? null;

describe('the table', () => {
  it('lists the candidacies; Approve is offered where the candidacy can be approved, Reject where the relay can take a decision', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A), rowOf('c2', B, { canApprove: false, problems: ['x'] })]} timeline={TIMELINE} onAction={vi.fn()} />);
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Approve laptop' })).toBeInTheDocument();
    expect(within(tableRow('laptop')).getByRole('button', { name: 'Reject laptop' })).toBeInTheDocument();
    expect(within(tableRow('phone')).queryByRole('button', { name: /^Approve/ })).toBeNull();
    expect(within(tableRow('phone')).getByRole('button', { name: 'Reject phone' })).toBeInTheDocument();
  });

  it('keeps only the columns that fit without breaking a word (name, age, status, actions): hostname and address are in the row expansion', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A, { name: 'macbook-pro-de-wadeck', bindingText: '- hostname: MACBOOK-PRO-DE-WADECK\n- seen from: 203.0.113.7' })]} onAction={vi.fn()} />);
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Name', 'Age', 'Status']));
    expect(headers).not.toContain('Hostname');
    expect(headers).not.toContain('Seen from');
    // The name and the age never wrap (a word is never cut): no break class on the cell.
    expect(within(tableRow('macbook-pro-de-wadeck')).getByText('macbook-pro-de-wadeck').closest('td')?.className).toMatch(/whitespace-nowrap/);
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(screen.getByText(/MACBOOK-PRO-DE-WADECK/)).toBeInTheDocument();
  });

  it('the Status is a Badge (warning while pending, danger when it cannot be approved, success once approved), the whole status text is its tooltip (#258)', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A), rowOf('c2', B, { canApprove: false, problems: ['the candidacy is expired'], statusText: 'Cannot be approved: the candidacy is expired' })]} />);
    const pending = screen.getByText('Pending');
    expect(pending.className).toMatch(/rounded/);
    expect(pending.className).toMatch(/bg-warning-bg/);
    const refused = screen.getByText('Cannot be approved: expired');
    expect(refused.className).toMatch(/bg-danger-bg/);
    expect(await hoverTip(refused)).toBe('Cannot be approved: the candidacy is expired');
  });

  it('the row expansion shows the name once (the details of the module already start with it)', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(screen.getAllByText('name: laptop')).toHaveLength(1);
  });

  it('Reject asks first, INLINE (no dialog) in a region that names the machine ("Reject laptop?", buttons Cancel and Reject), then goes through the page action of the view with the row (its reload stays the page\'s)', async () => {
    const onAction = vi.fn();
    render(<CandidaciesTable rows={[rowOf('c1', A)]} onAction={onAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reject laptop' }));
    const dialog = await screen.findByRole('region', { name: 'Reject laptop?' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dialog).toHaveTextContent('Reject laptop?');
    expect(dialog).toHaveTextContent('laptop is refused and must post a new candidacy to ask again');
    expect(within(dialog).getByText('machine join --resume')).toBeInTheDocument();
    expect(dialog.textContent).not.toContain('`');
    // Nothing is sent until the person confirms; the region has the focus, so Enter presses nothing.
    expect(onAction).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog).toHaveFocus());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    // The name goes with the request, so the route can answer "laptop rejected" instead of the id of the candidacy.
    expect(onAction).toHaveBeenCalledWith('reject', expect.objectContaining({ id: 'c1' }), { body: { name: 'laptop' } });
    expect(screen.queryByRole('region', { name: 'Reject laptop?' })).toBeNull();
  });

  it('Cancel in the Reject confirmation sends nothing', async () => {
    const onAction = vi.fn();
    render(<CandidaciesTable rows={[rowOf('c1', A)]} onAction={onAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reject laptop' }));
    await userEvent.click(within(await screen.findByRole('region', { name: 'Reject laptop?' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Reject laptop?' })).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
  });

  it('Reject without the action wired says so with the fix', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reject laptop' }));
    await userEvent.click(within(await screen.findByRole('region', { name: 'Reject laptop?' })).getByRole('button', { name: 'Reject' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Reject is not wired to this page');
  });

  it('the row expansion shows the details (never empty)', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} onAction={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(screen.getByText(new RegExp(A.uuid))).toBeInTheDocument();
  });

  it('says so when nothing is pending', () => {
    render(<CandidaciesTable rows={[]} emptyMessage="No pending candidacy" onAction={vi.fn()} />);
    expect(screen.getByText('No pending candidacy')).toBeInTheDocument();
  });
});

describe('the security codes kept after an approval', () => {
  const KEPT = [{ uuid: A.uuid, name: 'laptop', code: '12345 67890 12345 67890 12345', ageText: '10 min' }];

  it('are readable again, closed by default: one "Show security code" per recently approved machine, with the code and where it must read the same', async () => {
    render(<CandidaciesTable rows={[]} approvals={KEPT} onAction={vi.fn()} />);
    expect(screen.queryByLabelText('Security code')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show security code: laptop (approved 10 min ago)' }));
    expect(screen.getByLabelText('Security code')).toHaveTextContent('12345 67890 12345 67890 12345');
    expect(document.body.textContent).toMatch(/must read exactly the same on laptop/);
    expect(document.body.textContent).toMatch(/decisive confirmation is made on laptop/);
    // Read again later: nothing to press, nothing recorded from here.
    expect(screen.queryByRole('button', { name: 'Codes match' })).toBeNull();
  });

  it('none kept: nothing is shown', () => {
    render(<CandidaciesTable rows={[]} approvals={[]} onAction={vi.fn()} />);
    expect(screen.queryByText(/Security codes/)).toBeNull();
  });

  it('a file of codes the module could not read is said, with the fix, instead of silently showing none', () => {
    render(<CandidaciesTable rows={[]} approvalsProblem="approval-codes.json is damaged (x): delete it" onAction={vi.fn()} />);
    expect(screen.getByText(/approval-codes\.json is damaged.*delete it/)).toBeInTheDocument();
  });
});

describe('Approve (inline: the page stays usable)', () => {
  const region = (): HTMLElement => screen.getByRole('region', { name: /^Approval of / });
  const noOverlay = (): void => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    // Nothing of the page is made inert or hidden from assistive technology behind an overlay.
    expect(document.querySelector('[inert]')).toBeNull();
    expect(screen.getByTestId('candidacies-root')).not.toHaveAttribute('aria-hidden');
    expect(document.body.style.overflow).not.toBe('hidden');
  };
  // Holds the delivery of the documents until released: the approval is then "running" with the relay holding it.
  const holdDelivery = (): { release: () => void } => {
    const shell = Reflect.get(globalThis, '__APP_CORE_SHELL__') as { fetcher: (url: string, params?: Record<string, string>, body?: unknown, headers?: Record<string, string>) => Promise<unknown> };
    const inner = shell.fetcher;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    shell.fetcher = async (url, params, body, headers) => {
      if (url === 'POST /api/modules/machine/approve-distribute') {
        await gate;
      }
      return inner(url, params, body, headers);
    };
    return { release: () => release() };
  };

  it('opens the approval of that row as a region under the table (PIN first, no dialog), Cancel closes it and signs nothing', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    expect(await screen.findByRole('region', { name: 'Approval of laptop' })).toHaveTextContent('Approve laptop?');
    noOverlay();
    // The table is still there, beside the timeline, and the field has the focus.
    expect(screen.getByRole('table')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Approval of laptop' })).toBeNull();
    expect(calls.some((c) => c.url.startsWith('POST'))).toBe(false);
    // Every call of the page carries the module header (the sensitive routes refuse without it).
    expect(calls.every((c) => c.headers?.['x-machine-module'] === '1')).toBe(true);
  });

  it('the timeline follows the phases: untouched until the passphrase is used, then the documents are sent (signed done, distributed current, code to do), then the code waits on the candidate machine', async () => {
    const hold = holdDelivery();
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} onRefresh={vi.fn(async () => undefined)} />);
    const steps = (): string[] => ['Details checked', 'Passphrase and signature', 'Documents distributed', 'Security code compared'].map((t) => statusOf(t) as string);
    expect(steps()).toEqual(['current', 'todo', 'todo', 'todo']);
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    expect(steps()).toEqual(['current', 'todo', 'todo', 'todo']);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    // The relay holds the approval and the documents are on their way: the panel says it, and the timeline of the page is in the same state.
    expect(await screen.findByRole('status', { name: 'Sending the documents...' }, { timeout: 20_000 })).toBeInTheDocument();
    await waitFor(() => expect(steps()).toEqual(['done', 'done', 'current', 'todo']));
    noOverlay();
    hold.release();
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    expect(steps()).toEqual(['done', 'done', 'done', 'current']);
    // The code step is worded as waiting on the candidate machine: nothing on this page can make it done.
    expect(screen.getByText(/Waiting for you on laptop: compare the code with the one it shows and answer there/)).toBeInTheDocument();
    expect(screen.getByText(/1 waiting in the relay inbox/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Codes match|Codes differ/ })).toBeNull();
  }, 60_000);

  it('the panel STAYS after success with the code and the result (nothing closes it, no refresh yet); Close ends it and the list catches up with the relay', async () => {
    const onRefresh = vi.fn(async () => undefined);
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} onRefresh={onRefresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    expect(region()).toHaveTextContent('laptop approved');
    expect(within(region()).getByLabelText('Security code')).toBeInTheDocument();
    noOverlay();
    expect(onRefresh).not.toHaveBeenCalled();
    await userEvent.click(within(region()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'Approval of laptop' })).toBeNull();
    // The list catches up with the relay: the approved candidacy leaves the pending ones.
    expect(onRefresh).toHaveBeenCalledWith('candidacies');
    expect(statusOf('Passphrase and signature')).toBe('done');
  }, 60_000);

  it('a second approval while one is running is REFUSED with a message that names both machines; the running one is untouched and the rest of the page works', async () => {
    const hold = holdDelivery();
    render(<CandidaciesTable rows={[rowOf('c1', A), rowOf('c2', B)]} timeline={TIMELINE} onAction={vi.fn()} onRefresh={vi.fn(async () => undefined)} />);
    await userEvent.click(within(tableRow('laptop')).getByRole('button', { name: 'Approve laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    await screen.findByRole('status', { name: 'Sending the documents...' }, { timeout: 20_000 });
    const before = calls.length;
    await userEvent.click(within(tableRow('phone')).getByRole('button', { name: 'Approve phone' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Approving laptop is still running: wait for it to finish before approving phone. Nothing was started for phone.');
    // The panel is still the one of laptop, nothing was asked or sent for phone.
    expect(region()).toHaveAccessibleName('Approval of laptop');
    expect(calls.slice(before).filter((c) => c.url.includes(B.uuid))).toEqual([]);
    // The page is not blocked: another row opens its details and Reject of that row still asks.
    await userEvent.click(within(tableRow('phone')).getByRole('button', { name: 'Expand row' }));
    expect(screen.getByText(new RegExp(B.uuid))).toBeInTheDocument();
    await userEvent.click(within(tableRow('phone')).getByRole('button', { name: 'Reject phone' }));
    expect(screen.getByRole('region', { name: 'Reject phone?' })).toBeInTheDocument();
    noOverlay();
    hold.release();
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    // Once it is done the refusal is gone, and approving another row is possible again.
    await userEvent.click(within(tableRow('phone')).getByRole('button', { name: 'Approve phone' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Approval of phone' })).toBeInTheDocument());
    expect(screen.queryByText(/is still running/)).toBeNull();
  }, 60_000);

  it('Approve on the row that was just approved says it is done (close the panel to refresh the list) instead of starting again', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} onRefresh={vi.fn(async () => undefined)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), PASSPHRASE);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    await screen.findByLabelText('Security code', {}, { timeout: 20_000 });
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    expect(screen.getByRole('alert')).toHaveTextContent('laptop is already approved');
    expect(region()).toHaveTextContent('laptop approved');
  }, 60_000);

  it('a refused approval leaves the timeline as the module computed it, and the panel stays for another try', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Approve laptop' }));
    await userEvent.type(await screen.findByLabelText('Admin passphrase'), 'not the passphrase');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and approve' }));
    await screen.findByRole('alert', {}, { timeout: 20_000 });
    expect([statusOf('Details checked'), statusOf('Passphrase and signature')]).toEqual(['current', 'todo']);
    expect(region()).toHaveTextContent('Approve laptop?');
  }, 60_000);
});

describe('long texts never hide the actions (UX review 4, a)', () => {
  const LONG_NAME = 'thinkcentre-workstation-office-2nd-floor-very-long-hostname-b';

  it('a 60-character name is one line cut at a fixed width, the whole name is its tooltip and the first line of the row expansion; Approve and Reject stay in the row, never wrapped', async () => {
    // jsdom measures nothing: the dsl-ui Text tooltip opens only when the text is cut, so every text looks cut in this test.
    onTestFinished(makeEveryTextLookCut());
    render(<CandidaciesTable rows={[rowOf('c1', A, { name: LONG_NAME, bindingText: `- name: ${LONG_NAME}` })]} onAction={vi.fn()} />);
    const row = tableRow(LONG_NAME);
    const text = getByVisibleText(LONG_NAME, row);
    expect(text.className).toMatch(/ truncate |^truncate | truncate$/);
    expect(text.className).toContain('max-w-[128px]');
    expect(await hoverTip(text)).toBe(LONG_NAME);
    expect(within(row).getByRole('button', { name: `Approve ${LONG_NAME}` })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: `Reject ${LONG_NAME}` }).closest('td')?.className).toMatch(/whitespace-nowrap/);
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(screen.getAllByText(new RegExp(LONG_NAME)).length).toBeGreaterThan(1);
  });

  it('the status wraps at its spaces only: no word is cut in the middle (the cell breaks nowhere inside a word)', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A, { statusText: 'Warning: uuid already bound to a token', canApprove: false })]} onAction={vi.fn()} />);
    const text = within(tableRow('laptop')).getByText('Warning: uuid already bound to a token');
    // The column is `wrap: words` of the DataTable (the cell breaks between words); its value is a Badge (#258).
    const cell = text.closest('td') as HTMLElement;
    expect(text.className).toMatch(/rounded/);
    expect(cell.className).toMatch(/break-words/);
    expect(cell.className).not.toMatch(/break-all/);
  });

  it('the reason a candidacy cannot be approved is in the status, in a few words', async () => {
    const EXPIRED = 'this candidacy is expired: the candidate must post a new one (`machine join --resume`)';
    render(<CandidaciesTable rows={[rowOf('c1', A, { statusText: `Cannot be approved: ${EXPIRED}`, problems: [EXPIRED], canApprove: false, canDecide: false })]} onAction={vi.fn()} />);
    expect(within(tableRow('laptop')).getByText('Cannot be approved: expired')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    // Not the sr-only copy of the Badge tooltip, the sentence of the row expansion.
    expect(getByVisibleText(/the candidate must post a new one/)).toBeInTheDocument();
  });

  it('an expired candidacy has no Reject, and the row expansion says why (the relay drops it and refuses a decision on it: 404)', async () => {
    const EXPIRED = 'this candidacy is expired: the candidate must post a new one (`machine join --resume`)';
    render(<CandidaciesTable rows={[rowOf('c1', A, { statusText: `Cannot be approved: ${EXPIRED}`, problems: [EXPIRED], canApprove: false, canDecide: false })]} onAction={vi.fn()} />);
    expect(within(tableRow('laptop')).queryByRole('button', { name: /^Reject/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(screen.getByText(/Nothing to reject/)).toBeInTheDocument();
  });
});

describe('the status column and the empty and failed states (UX review)', () => {
  const LONG = 'Cannot be approved: the candidacy carries no uuid (posted by an older `machine join`, or the relay dropped it): reject it, and ask the candidate to run `machine join --resume`';

  it('the status cell is a short headline that WRAPS (it takes the width left, so the actions are never pushed out of view at 1024 px); the whole sentence is in the row expansion', async () => {
    render(<CandidaciesTable rows={[rowOf('c1', A, { statusText: LONG, canApprove: false })]} onAction={vi.fn()} />);
    const cell = within(tableRow('laptop')).getByText('Cannot be approved').closest('td') as HTMLElement;
    expect(cell.className).not.toMatch(/whitespace-nowrap/);
    // Name, age and the buttons never wrap: they keep their width.
    const row = tableRow('laptop');
    expect(within(row).getByText('laptop').closest('td')?.className).toMatch(/whitespace-nowrap/);
    expect(within(row).getByText('30 s').closest('td')?.className).toMatch(/whitespace-nowrap/);
    expect(within(row).getByRole('button', { name: 'Reject laptop' }).closest('td')?.className).toMatch(/whitespace-nowrap/);
    // What is seen: the sr-only copy of the Badge tooltip holds the whole sentence on purpose.
    expect(visibleText(cell)).not.toContain('carries no uuid');
    await userEvent.click(screen.getByRole('button', { name: 'Expand row' }));
    expect(getByVisibleText(/the candidacy carries no uuid/)).toBeInTheDocument();
  });

  it('a short status is shown as it is', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} onAction={vi.fn()} />);
    expect(within(tableRow('laptop')).getByText('Pending')).toBeInTheDocument();
  });

  it('nothing pending: the empty state says it and names the next step, with the command in monospace (no backtick), padded and in one line; no timeline of five "To do" steps is drawn', () => {
    render(<CandidaciesTable rows={[]} timeline={TIMELINE} onAction={vi.fn()} />);
    expect(screen.getByText('machine join')).toBeInTheDocument();
    const empty = screen.getByTestId('empty-candidacies');
    expect(empty).toHaveTextContent('No pending candidacy. Run machine join on the new machine to enroll it.');
    expect(empty.textContent).not.toContain('`');
    expect(empty.className).toMatch(/\bpy-\d+/);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('Candidacy received')).toBeNull();
    expect(screen.queryByText('To do')).toBeNull();
  });

  it('a failed load of the relay is ONE alert above the table (cause, Retry that reloads the page sources), the whole message folded, the empty text is NOT shown', async () => {
    const message = 'the relay is unreachable at https://r.example (fetch failed): check the network and that the relay runs';
    const onRefresh = vi.fn(async () => undefined);
    render(<CandidaciesTable rows={[]} timeline={TIMELINE} sourceErrors={{ candidacies: { message, status: 502 } }} onAction={vi.fn()} onRefresh={onRefresh} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load the candidacies: the relay is unreachable at https://r.example. Check the network and that the relay runs.');
    expect(screen.queryByTestId('empty-candidacies')).toBeNull();
    expect(screen.queryByText('No pending candidacy')).toBeNull();
    expect(screen.queryByText('Candidacy received')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByText('Details'));
    expect(screen.getByText(/HTTP 502/)).toBeInTheDocument();
  });

  it('no admin relay token is NOT an error: a to-configure state with the login button, no alert, no empty text, no command in the sentence', async () => {
    const message = 'this machine holds no admin relay token (no relay-admin.json): approving needs it. Run `machine admin login` and confirm the request';
    // The page asks the daemon what the login is doing: nothing yet.
    const shell = Reflect.get(globalThis, '__APP_CORE_SHELL__') as { fetcher: (url: string) => Promise<unknown> };
    const inner = shell.fetcher;
    shell.fetcher = async (url: string) => (url === 'GET /api/modules/machine/admin-login' ? { ok: true, state: 'idle' } : inner(url));
    render(<CandidaciesTable rows={[]} timeline={TIMELINE} sourceErrors={{ candidacies: { message, status: 503 } }} onAction={vi.fn()} onRefresh={async () => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByText('To see the candidacies, this machine needs an admin relay token. It has none yet.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Log in to the relay' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/machine admin login/);
    expect(screen.queryByTestId('empty-candidacies')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a failed poll that keeps the rows shown before: the alert is above them, the rows stay', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} sourceErrors={{ candidacies: { message: 'the relay is unreachable at https://r.example (fetch failed): check the network' } }} onAction={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the candidacies');
    expect(within(tableRow('laptop')).getByText('Pending')).toBeInTheDocument();
  });

  it('the failure of ANOTHER source is not this table\'s alert', () => {
    render(<CandidaciesTable rows={[]} sourceErrors={{ machines: { message: 'boom' } }} onAction={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the focus after a panel closes (UX review 4, b)', () => {
  it('Cancel in the Reject confirmation gives the focus back to the Reject button of the row, not to the page body', async () => {
    const user = userEvent.setup();
    render(<CandidaciesTable rows={[rowOf('c1', A)]} onAction={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Reject laptop' }));
    await user.click(within(await screen.findByRole('region', { name: 'Reject laptop?' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Reject laptop?' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reject laptop' })).toHaveFocus());
  });

  it('Cancel in the Approve panel gives the focus back to the Approve button of the row', async () => {
    const user = userEvent.setup();
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={TIMELINE} onAction={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Approve laptop' }));
    await screen.findByLabelText('Admin passphrase');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve laptop' })).toHaveFocus());
  });

  it('a Reject that removes the row (the list reloads) leaves the focus on the list, never on the page body', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CandidaciesTable rows={[rowOf('c1', A), rowOf('c2', B)]} onAction={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Reject laptop' }));
    await user.click(within(await screen.findByRole('region', { name: 'Reject laptop?' })).getByRole('button', { name: 'Reject' }));
    rerender(<CandidaciesTable rows={[rowOf('c2', B)]} onAction={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('candidacies-root')).toContainElement(document.activeElement as HTMLElement));
  });
});

describe('the approval timeline (dsl-ui VerticalTimeline)', () => {
  const FIVE: TimelineStep[] = [
    { id: 'received', title: 'Candidacy received', status: 'done' },
    { id: 'checked', title: 'Details checked', status: 'current', description: 'Run `machine join` on it' },
    { id: 'signed', title: 'Passphrase and signature', status: 'todo' },
    { id: 'distributed', title: 'Documents distributed', status: 'unrecorded' },
    { id: 'final-code', title: 'Security code compared', status: 'skipped' },
  ];

  it('is a named list that writes every status; an unrecorded step says "Not recorded by this page" (our wording), a skipped one "Not needed"', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={FIVE} onAction={vi.fn()} />);
    const list = screen.getByRole('list', { name: 'Approval steps' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-status'))).toEqual(['done', 'current', 'todo', 'unrecorded', 'skipped']);
    expect(within(items[3]!).getByText('Not recorded by this page')).toBeInTheDocument();
    expect(within(items[4]!).getByText('Not needed')).toBeInTheDocument();
    expect(items[3]!.querySelector('[data-part="marker"]')).toHaveClass('border-dashed');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
  });

  it('shows a command of a description in monospace', () => {
    render(<CandidaciesTable rows={[rowOf('c1', A)]} timeline={FIVE} onAction={vi.fn()} />);
    expect(screen.getByText('machine join').tagName).toBe('CODE');
  });
});
