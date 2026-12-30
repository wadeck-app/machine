import React from 'react';
import { compileRoutes, matchScenarioRoute } from '@wadeck-app/app-core-sdk/scenarios';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsRoutes } from '@wadeck-app/app-module-machine/src/commons/machinesRequestsMock.js';
import { requestsSetsSeed } from '@wadeck-app/app-module-machine/src/commons/machinesRequestsSetsSeed.js';
import { SCENARIO_PASSPHRASE } from '@wadeck-app/app-module-machine/src/commons/scenarioList.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { signingsSettled } from '../lib/allowFlow.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { RequestsTable, type RequestsTableProps } from './RequestsTable.js';

// Sets of commands in the unified table, driven by the SCENARIO `requests-set-waiting` of the module (the shell is a stub whose fetcher answers with the mock routes) and the REAL
// crypto of the browser: a batch Allow that holds a set and a single request signs ONE policy for both, then marks what was not ticked. Each unlock derives 600 000 PBKDF2 rounds.

const P = '/api/modules/machine';
interface Call { url: string; body: unknown }
let calls: Call[];
let routes: ReturnType<typeof requestsRoutes>;
let resolveFails: string | undefined;
let allowFails: string | undefined;
// The read of the policy of a machine (GET /allow/<machine>) waits for this promise when a test holds it: the dialog is then seen while it reads.
let holdReads: Promise<void> | undefined;

function install(seed: Parameters<typeof requestsSetsSeed>[0] = 'requests-set-waiting'): void {
  routes = requestsRoutes(requestsSetsSeed(seed, Date.now()));
  const compiled = compileRoutes(routes);
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    if (holdReads !== undefined && url.startsWith(`GET ${P}/allow/`)) {
      await holdReads;
    }
    if (allowFails !== undefined && url === `POST ${P}/allow`) {
      throw new Error(allowFails);
    }
    if (resolveFails !== undefined && url === `POST ${P}/allow-sets/resolve`) {
      throw new Error(resolveFails);
    }
    const [method, path] = url.split(' ') as [string, string];
    const found = matchScenarioRoute(compiled, method, path);
    if (found === undefined) {
      throw new Error(`the scenario answers no ${url}`);
    }
    const out = await found.handler({ method, path, params: found.params, query: new URLSearchParams(), body });
    const status = out.status ?? 200;
    if (status >= 400) {
      throw Object.assign(new Error((out.body as { message: string }).message), { status, kind: (out.body as { kind: string }).kind });
    }
    return out.body;
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate: vi.fn(async () => undefined), fetcher }, configurable: true, writable: true });
}

beforeEach(() => {
  adminKeyHolder.reset();
  window.localStorage.clear();
  calls = [];
  resolveFails = undefined;
  allowFails = undefined;
  holdReads = undefined;
});
afterEach(async () => {
  await signingsSettled();
  adminKeyHolder.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const get = (path: string): any => ((routes[`GET ${P}${path}`] as (r: unknown) => { body: unknown })({ params: {}, body: undefined })).body;

/** The table as the page feeds it from the scenario; the last entry of the set is a renewal (proposed unticked: it is marked declined). */
function propsOf(): RequestsTableProps {
  const page = get('/requests');
  const sets: AllowSet[] = page.sets.map((s: AllowSet) => ({ ...s, entries: s.entries.map((e, i) => (i === s.entries.length - 1 ? { ...e, status: 'renew', selected: false, pickable: true } : e)) }));
  return {
    selfUuid: page.machine.uuid,
    held: page.waiting.map((w: object) => ({ ...w, fetchedAtMs: Date.now(), targetName: page.machine.name })),
    allow: page.allow,
    refused: [],
    sets: sets.map((set) => ({ set, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: Date.now() })),
  };
}

function propsOf13(): RequestsTableProps {
  const page = get('/requests');
  return { ...propsOf(), sets: page.sets.map((set: AllowSet) => ({ set, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: Date.now() })) };
}

async function unlock(): Promise<void> {
  const { file } = get('/admin-key') as { file: string };
  adminKeyHolder.hold(await unlockAdminKey(file, SCENARIO_PASSPHRASE, { extractable: false }));
}

const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const rowOf = (text: string) => rows().find((r) => r.textContent?.includes(text)) as HTMLElement;
const posts = (path: string) => calls.filter((c) => c.url === `POST ${P}${path}`);

describe('a set of commands in the batch Allow of the table (real crypto)', () => {
  it('the set row has a select box, and Allow and Deny in its actions (one Allow, no Review)', () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    const row = rowOf('task remote');
    expect(within(row).getAllByRole('checkbox').length).toBeGreaterThan(0);
    expect(within(row).getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(within(row).getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(within(row).queryByRole('button', { name: 'Review' })).toBeNull();
  });

  it('MACH-211: the dialog of a set names the grant: n of m entries in the title, the machine, each entry with its shell and text, the stdin rule, and the hints of the callers as an explicit choice', async () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getAllByRole('checkbox')[0] as HTMLElement);
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: Once' }));
    const dialog = await screen.findByRole('dialog', { name: /^Allow 5 of 5 entries of "task remote" on / });
    const grant = await within(dialog).findByTestId('grant-list');
    expect(grant).toHaveTextContent(/^On /);
    expect(within(grant).getByText('flow status')).toBeVisible();
    expect(within(grant).getAllByText('Shell: sh').length).toBeGreaterThan(0);
    expect(within(grant).getAllByTestId('stdin-badge').length).toBeGreaterThan(0);
    // The entries asked different lifetimes and the owner picked Once in the bar: the asks are reported, the choice is the owner's.
    expect(await within(dialog).findByTestId('lifetime-hint')).toHaveTextContent(/The callers asked for .*The lifetime below is the one you chose\./);
  });

  it('Allow of a ticked set and a ticked single request signs ONE policy for both, with EVERY entry of the set (ticking a set ticks all, MACH-232), and declines none', async () => {
    install();
    await unlock();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('uname -a')).getByRole('checkbox'));
    await userEvent.click(within(rowOf('task remote')).getAllByRole('checkbox')[0] as HTMLElement);
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: Once' }));
    const dialog = await screen.findByRole('dialog');
    // The dialog only READS what is ticked in the open row (ticking the row ticked everything, the renewal too): it has no entry to tick.
    expect(await within(dialog).findByText(/Set "task remote" from .*: 5 of 5 entries ticked/)).toBeInTheDocument();
    expect(within(dialog).queryAllByTestId('set-entry')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(posts('/allow')).toHaveLength(1), { timeout: 20_000 });
    expect(posts('/allow-sets/resolve')).toHaveLength(0);
    const body = (posts('/allow')[0] as Call).body as { policy: { body: { defaults: Array<{ command?: string; template?: string }> } } };
    const commands = body.policy.body.defaults.map((d) => d.command ?? d.template ?? '');
    expect(commands).toContain('uname -a');
    expect(commands).toContain('task list --json');
    expect(commands.some((c) => c.includes('<'))).toBe(true);
    await waitFor(() => expect(screen.queryByText('task remote')).toBeNull());
  }, 40_000);

  it('a mark that fails after the delivery is a visible warning that says the policy IS signed', async () => {
    install();
    resolveFails = 'the set already ended: withdrawn by its caller';
    await unlock();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    expect(await screen.findByText(/The policy is signed, but the entries you did not tick \(5\) could not be marked declined: the set already ended/, undefined, { timeout: 20_000 })).toBeInTheDocument();
    expect(posts('/allow')).toHaveLength(1);
  }, 40_000);

  it('an entry unticked in the open row is not signed and is marked declined with the others', async () => {
    install();
    await unlock();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select entry 1' }));
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts('/allow-sets/resolve')).toHaveLength(1), { timeout: 20_000 });
    const body = (posts('/allow')[0] as Call).body as { policy: { body: { defaults: Array<{ command?: string; template?: string }> } } };
    expect(body.policy.body.defaults.map((d) => d.command ?? '')).not.toContain('task list --json');
    expect(posts('/allow-sets/resolve')[0]?.body).toMatchObject({ declined: [1, 5] });
  }, 40_000);

  it('a set the machine refused stays in the table with its ticks and its Allow, and the line above says why (nothing is lost)', async () => {
    install();
    allowFails = 'the machine is not reachable';
    await unlock();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    expect(await screen.findByText(/The set "task remote" was not allowed: .*the machine is not reachable/, undefined, { timeout: 20_000 })).toBeInTheDocument();
    await waitFor(() => expect(within(rowOf('task remote')).getByRole('button', { name: 'Allow' })).toBeEnabled());
    expect(posts('/allow-sets/resolve')).toHaveLength(0);
  }, 40_000);

  it('D-set-allow-autosign: with the key unlocked the Allow icon of a set signs at once, no "How long?" dialog, the ticked entries in ONE policy', async () => {
    install();
    await unlock();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts('/allow-sets/resolve')).toHaveLength(1), { timeout: 20_000 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign and allow' })).toBeNull();
    expect(posts('/allow')).toHaveLength(1);
    expect(posts('/allow-sets/resolve')[0]?.body).toMatchObject({ declined: [5] });
  }, 40_000);

  it('D-set-allow-autosign: with the key locked (no extension) the Allow icon of a set still opens the dialog that asks the passphrase, nothing is signed', async () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: 'Sign and allow' })).toBeInTheDocument();
    expect(posts('/allow')).toHaveLength(0);
  }, 40_000);

  it('D-set-allow-autosign: Safer mode with a flagged lifetime (permanent) keeps the dialog even with the key unlocked, nothing is signed', async () => {
    install();
    await unlock();
    render(<RequestsTable {...propsOf()} saferMode />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Allow for' }), 'permanent');
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: 'Sign and allow' })).toBeInTheDocument();
    expect(posts('/allow')).toHaveLength(0);
  }, 40_000);

  it('Deny of a set asks the reason and ends the whole set (the existing set Deny), nothing is signed', async () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Deny' }));
    await userEvent.type(screen.getByLabelText(/Reason for the caller/), 'not today');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(posts('/allow-sets/resolve')).toHaveLength(1));
    expect(posts('/allow-sets/resolve')[0]?.body).toMatchObject({ id: '5e7a0001', deny: true, reason: 'not today' });
    expect(posts('/allow')).toHaveLength(0);
    await waitFor(() => expect(screen.queryByText('task remote')).toBeNull());
  });
});

describe('MACH-255: the confirmation of a set of 13 commands is proportional to what changes', () => {
  it('shows a busy line at once, then one summary, ONE shell, ONE legend, and the Sign button', async () => {
    install('requests-set-flow-13');
    let release: () => void = () => undefined;
    holdReads = new Promise<void>((resolve) => (release = resolve));
    render(<RequestsTable {...propsOf13()} />);
    await userEvent.click(within(rowOf('flow remote')).getAllByRole('checkbox')[0] as HTMLElement);
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: Once' }));
    // Synchronous: no await between the click and this read, the policy has not been read yet.
    const dialog = screen.getByRole('dialog', { name: /^Allow 13 of 13 entries of "flow remote" on / });
    expect(within(dialog).getByText(/Reading the policy of /)).toBeVisible();
    expect(within(dialog).queryByTestId('grant-list')).toBeNull();
    release();
    // The dialog is a new element once the policy is read (it asks, it no longer only informs): read it again.
    const grant = await screen.findByTestId('grant-list', undefined, { timeout: 10_000 });
    expect(within(grant).getAllByText(/Also matches other commands of the same form/)).toHaveLength(1);
    expect(within(grant).getAllByText('Shell: sh')).toHaveLength(1);
    expect(screen.queryByText(/Reading the policy of /)).toBeNull();
    expect(screen.getByText(/^13 commands on .*, shell sh: .*10 with parameters that accept any value/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign and allow' })).toBeInTheDocument();
  });
});

describe('the lifetime picked in the batch bar opens the confirmation (scenario policy, no signature)', () => {
  const pick = async (...commands: string[]) => {
    for (const command of commands) await userEvent.click(within(rowOf(command)).getByRole('checkbox'));
  };

  it('15 min: the dialog still shows the lifetime, set to 15 minutes, can be changed, and still has the signature button', async () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    await pick('uname -a');
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: 15 min' }));
    const dialog = await screen.findByRole('dialog');
    const select = await within(dialog).findByLabelText('How long?', undefined, { timeout: 10_000 });
    expect(select).toHaveValue('15m');
    expect(within(dialog).getByRole('button', { name: 'Sign and allow' })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'permanent');
    expect(select).toHaveValue('permanent');
  });

  it('1 week (under More...) is not a preset of the dialog: it opens as a custom duration of 7d', async () => {
    install();
    render(<RequestsTable {...propsOf()} />);
    await pick('uname -a');
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: more options' }));
    await userEvent.click(screen.getByRole('menuitem', { name: '1 week' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('How long?', undefined, { timeout: 10_000 })).toHaveValue('custom');
    expect(within(dialog).getByLabelText('Duration')).toHaveValue('7d');
  });
});

describe('one click on a set with the signer extension (user order 2026-12-19): the popup of the extension is the only confirmation', () => {
  async function extensionOn(behavior: Partial<FakeExtension['behavior']> = {}): Promise<FakeExtension> {
    const { file } = get('/admin-key') as { file: string };
    const key = await unlockAdminKey(file, SCENARIO_PASSPHRASE, { extractable: false });
    const fake = await createFakeExtensionPort({ key: { privateKey: key.privateKey, publicKey: key.publicKey }, behavior });
    signerRoute.reset();
    signerRoute.setPort(fake);
    signerRoute.setEnabled(true);
    return fake;
  }
  afterEach(() => signerRoute.reset());

  it('the row button says Allow, and ONE click signs the default-ticked entries once through the extension, then marks the unticked one declined', async () => {
    install();
    const fake = await extensionOn();
    render(<RequestsTable {...propsOf()} />);
    const button = await within(rowOf('task remote')).findByRole('button', { name: 'Allow' });
    await userEvent.click(button);
    await waitFor(() => expect(posts('/allow-sets/resolve')).toHaveLength(1), { timeout: 20_000 });
    expect(fake.shown).toHaveLength(1);
    expect(posts('/allow')).toHaveLength(1);
    const body = (posts('/allow')[0] as Call).body as { policy: { body: { defaults: Array<{ command?: string; limits?: { maxCalls?: number } }> } } };
    expect(body.policy.body.defaults.map((d) => d.command ?? '')).toContain('task list --json');
    expect(body.policy.body.defaults.every((d) => d.limits?.maxCalls === 1)).toBe(true);
    expect(posts('/allow-sets/resolve')[0]?.body).toMatchObject({ declined: [5] });
  }, 40_000);

  it('the human refuses in the extension window: nothing is posted and the dialog says why, with the way on', async () => {
    install();
    const fake = await extensionOn({ popup: 'refuse', refuseReason: 'I did not ask for this' });
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(await within(rowOf('task remote')).findByRole('button', { name: 'Allow' }));
    expect(await screen.findByText(/I did not ask for this/, undefined, { timeout: 20_000 })).toBeInTheDocument();
    expect(fake.shown).toHaveLength(1);
    expect(posts('/allow')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  }, 40_000);

  it('the lifetime picked in the BATCH bar goes straight to the extension window: no "How long?" dialog to confirm (task 375)', async () => {
    install();
    const fake = await extensionOn();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('uname -a')).getByRole('checkbox'));
    await within(screen.getByRole('toolbar', { name: 'Batch actions' })).findByRole('button', { name: 'Allow: Permanent' });
    await userEvent.click(within(screen.getByRole('toolbar', { name: 'Batch actions' })).getByRole('button', { name: 'Allow: Permanent' }));
    await waitFor(() => expect(posts('/allow')).toHaveLength(1), { timeout: 20_000 });
    expect(fake.shown).toHaveLength(1);
    expect(screen.queryByLabelText('How long?')).toBeNull();
    const body = (posts('/allow')[0] as Call).body as { policy: { body: { defaults: Array<{ command?: string; limits?: { maxCalls?: number } }> } } };
    expect(body.policy.body.defaults.map((d) => d.command ?? '')).toContain('uname -a');
    expect(body.policy.body.defaults.some((d) => d.limits?.maxCalls === 1)).toBe(false);
  }, 40_000);

  it('the Allow button of a single request row goes straight to the extension window: no inline "Sign with extension" form to click again (task 375)', async () => {
    install();
    const fake = await extensionOn();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(await within(rowOf('uname -a')).findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts('/allow')).toHaveLength(1), { timeout: 20_000 });
    expect(fake.shown).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Sign with extension' })).toBeNull();
  }, 40_000);

  it('what is ticked in the open row is what the Allow icon of the row signs, through the extension, with the lifetime of the Allow for dropdown', async () => {
    install();
    const fake = await extensionOn();
    render(<RequestsTable {...propsOf()} />);
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Expand row' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select entry 1' }));
    expect(screen.queryByRole('button', { name: /^Allow \d+$/ })).toBeNull();
    await userEvent.click(within(rowOf('task remote')).getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts('/allow-sets/resolve')).toHaveLength(1), { timeout: 20_000 });
    expect(fake.shown).toHaveLength(1);
    const body = (posts('/allow')[0] as Call).body as { policy: { body: { defaults: Array<{ command?: string }> } } };
    expect(body.policy.body.defaults.map((d) => d.command ?? '')).not.toContain('task list --json');
    expect(posts('/allow-sets/resolve')[0]?.body).toMatchObject({ declined: [1, 5] });
  }, 40_000);
});
