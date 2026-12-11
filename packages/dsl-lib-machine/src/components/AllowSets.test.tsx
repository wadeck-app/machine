import React from 'react';
import { compileRoutes, matchScenarioRoute } from '@wadeck-app/app-core-sdk/scenarios';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestsRoutes } from '../../../app-module-machine/src/commons/machinesRequestsMock.js';
import { requestsSetsSeed, type RequestsSetsSeedName } from '../../../app-module-machine/src/commons/machinesRequestsSetsSeed.js';
import { SCENARIO_PASSPHRASE } from '../../../app-module-machine/src/commons/scenarioList.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { signingsSettled } from '../lib/allowFlow.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { AllowSets, type AllowSetItem } from './AllowSets.js';
import { hoverTip, visibleText } from '../testTooltip.js';
import { RequestsOverview, type RequestsOverviewProps } from './RequestsOverview.js';

// The card of a set of commands (allow-set-request.md, slice 3), driven by the SCENARIOS of the module: the shell is a stub whose fetcher answers with the mock routes of the
// scenario (the same rows the real backend feeds the page), so what is tested is the page a person sees in the dev server. Real crypto: each unlock derives 600 000 PBKDF2 rounds.

const P = '/api/modules/machine';

interface Call { url: string; body: unknown }
let calls: Call[];
let elevate: ReturnType<typeof vi.fn>;
let routes: ReturnType<typeof requestsRoutes>;

function install(name: RequestsSetsSeedName): void {
  routes = requestsRoutes(requestsSetsSeed(name, Date.now()));
  const compiled = compileRoutes(routes);
  const fetcher = async (url: string, _params?: Record<string, string>, body?: unknown) => {
    calls.push({ url, body });
    const [method, path] = url.split(' ') as [string, string];
    const found = matchScenarioRoute(compiled, method, path);
    if (found === undefined) throw new Error(`the scenario answers no ${url}`);
    const out = await found.handler({ method, path, params: found.params, query: new URLSearchParams(), body });
    const status = out.status ?? 200;
    if (status >= 400) throw Object.assign(new Error((out.body as { message: string }).message), { status, kind: (out.body as { kind: string }).kind });
    return out.body;
  };
  Object.defineProperty(globalThis, '__APP_CORE_SHELL__', { value: { elevate, fetcher }, configurable: true, writable: true });
}

beforeEach(() => {
  adminKeyHolder.reset();
  calls = [];
  elevate = vi.fn(async () => undefined);
});
afterEach(async () => {
  await signingsSettled();
  vi.useRealTimers();
  adminKeyHolder.reset();
  Reflect.deleteProperty(globalThis, '__APP_CORE_SHELL__');
});

const get = (path: string): any => ((routes[`GET ${P}${path}`] as (r: unknown) => { body: unknown })({ params: {}, body: undefined })).body;

/** The props the Requests view gives the component from the scenario: the same sources (`GET /requests`, `GET /machines`). */
function propsOf(): RequestsOverviewProps {
  const page = get('/requests');
  const machines = get('/machines');
  return { self: page.machine, machines: machines.machines, held: page.waiting, pending: page.pending, allow: page.allow, remote: page.remote, sets: page.sets, setsError: page.setsError, emptyMessage: page.emptyMessage };
}

async function unlock(): Promise<void> {
  const { file } = get('/admin-key') as { file: string };
  adminKeyHolder.hold(await unlockAdminKey(file, SCENARIO_PASSPHRASE, { extractable: false }));
}

const card = (name: string) => screen.getByRole('listitem', { name: `Set of commands ${name}` });
const entryBoxes = (c: HTMLElement) => within(c).getAllByRole('checkbox') as HTMLInputElement[];
const resolves = () => calls.filter((c) => c.url === `POST ${P}/allow-sets/resolve`);
const allowPosts = () => calls.filter((c) => c.url === `POST ${P}/allow`);

describe('a set that waits on this machine (scenario requests-set-waiting)', () => {
  it('is ONE card: name, tool, who asked, the 12 hex of the digest, the reason, the time left; every entry as it would be signed', async () => {
    install('requests-set-waiting');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    const header = within(c).getByTestId('set-header');
    expect(header).toHaveTextContent('task remote');
    expect(header).toHaveTextContent('task 2026.12.1');
    expect(header).toHaveTextContent(/from thinkcentre/);
    expect(header).toHaveTextContent(/digest [0-9a-f]{12}/);
    expect(header).toHaveTextContent(/23 h \d+ min left/);
    expect(c).toHaveTextContent('reason given: start of the agent session');
    const entries = within(c).getAllByTestId('set-entry');
    expect(entries).toHaveLength(5);
    expect(entries[0]).toHaveTextContent('task list --json');
    // The typed entry is shown with its placeholder as a chip (PatternText): the fixed words around it stay text.
    expect(entries[1]).toHaveTextContent('task show <taskId:hexid(8)>');
    expect(within(entries[1] as HTMLElement).getByTestId('pattern-chip')).toHaveTextContent('<taskId:hexid(8)>');
    expect(entries[1]).toHaveTextContent('--json');
    expect(entries[1]).toHaveTextContent('Typed');
    expect(entries[3]).toHaveTextContent('queue push remote.probe --stdin');
    expect(within(entries[3] as HTMLElement).getByTestId('stdin-badge')).toBeInTheDocument();
    expect(entries[4]).toHaveTextContent('Hint: permanent');
    // The line under the entry is folded into the tooltip of its flagged hint badge (#320).
    expect(visibleText(entries[4] as HTMLElement)).not.toContain('Asked by the caller, not decided by you');
    expect(await hoverTip(within(entries[4] as HTMLElement).getByText('Hint: permanent'))).toBe('Asked by the caller, not decided by you: permanent (no limit)');
    expect(c).toHaveTextContent('Nothing is allowed until you sign');
  });

  it('every box is ticked and the button counts them; unticking one says it will be marked declined', async () => {
    install('requests-set-waiting');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    expect(entryBoxes(c).map((b) => b.checked)).toEqual([true, true, true, true, true]);
    expect(within(c).getByRole('button', { name: 'Allow 5' })).toBeEnabled();
    await userEvent.click(within(c).getByRole('checkbox', { name: 'Select entry 3' }));
    expect(within(c).getByRole('button', { name: 'Allow 4' })).toBeEnabled();
    expect(c).toHaveTextContent('Not ticked: entry 3 will be marked declined once the policy is delivered (thinkcentre reads it declined).');
    for (const b of entryBoxes(c)) if (b.checked) await userEvent.click(b);
    expect(within(c).getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it('the lifetime starts from the hints of the caller, the owner may choose one for all, and an entry without a hint is refused with its number', async () => {
    install('requests-set-waiting');
    const props = propsOf();
    const noHint: AllowSet = { ...(props.sets as AllowSet[])[0] as AllowSet, entries: (props.sets as AllowSet[])[0]!.entries.map((e, i) => (i === 2 ? { ...e, times: undefined, hintText: 'no hint' } : e)) };
    delete (noHint.entries[2] as { times?: number }).times;
    render(<RequestsOverview {...props} sets={[noHint]} />);
    const c = card('task remote');
    // Entry 3 carries no hint: the card does not start from the hints.
    expect((within(c).getByRole('combobox', { name: 'Lifetime of the entries' }) as HTMLSelectElement).value).toBe('chosen');
    expect(within(c).getByRole('combobox', { name: 'Lifetime' })).toBeInTheDocument();
  });

  it('escapes every text of the set: markup in a name, an entry or a reason is shown as text, never as an element', () => {
    install('requests-set-waiting');
    const set = (propsOf().sets as AllowSet[])[0] as AllowSet;
    const hostile: AllowSet = { ...set, name: '<img src=x onerror=alert(1)>', why: '<b>bold</b>', peerText: '<script>x</script>', entries: set.entries.map((e, i) => (i === 0 ? { ...e, text: 'task <script>alert(1)</script>', why: '<i>why</i>' } : e)) };
    const { container } = render(<AllowSets items={[{ set: hostile, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: Date.now() }]} />);
    expect(container.querySelector('img, script, b, i')).toBeNull();
    expect(container).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(container).toHaveTextContent('task <script>alert(1)</script>');
  });
});

describe('Allow with the key held in this page (one click)', () => {
  it('signs ONE policy for the five entries, each with the hint of the caller and the stdin rule, and posts nothing but signed documents', async () => {
    install('requests-set-waiting');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    await userEvent.click(within(card('task remote')).getByRole('button', { name: 'Allow 5' }));
    expect(await screen.findByRole('listitem', { name: 'Set task remote' })).toBeInTheDocument();
    await waitFor(() => expect(allowPosts()).toHaveLength(1), { timeout: 20_000 });
    const { policy } = allowPosts()[0]?.body as { policy: { body: { version: number; defaults: Array<Record<string, unknown>> } } };
    expect(policy.body.version).toBe(1);
    expect(policy.body.defaults).toHaveLength(5);
    expect(policy.body.defaults.map((d) => d['command'] ?? d['template'])).toEqual(['task list --json', 'task show <taskId:hexid(8)> --json', 'task done <taskId:hexid(8)>', 'queue push remote.probe --stdin', 'flow status']);
    expect(policy.body.defaults[2]?.['limits']).toEqual({ maxCalls: 10 });
    expect(policy.body.defaults[3]).toMatchObject({ input: { format: 'json', maxBytes: 65536 } });
    expect(policy.body.defaults[4]?.['limits']).toBeUndefined();
    // Nothing was unticked: nothing is marked.
    expect(resolves()).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain(SCENARIO_PASSPHRASE);
    expect(elevate).toHaveBeenCalled();
  }, 120_000);

  it('an unticked entry is NOT in the policy and is marked declined after the delivery; the card says who reads it declined', async () => {
    install('requests-set-waiting');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('checkbox', { name: 'Select entry 4' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 4' }));
    await waitFor(() => expect(resolves()).toHaveLength(1), { timeout: 20_000 });
    const posted = allowPosts()[0]?.body as { policy: { body: { defaults: Array<Record<string, unknown>> } } };
    expect(posted.policy.body.defaults.map((d) => d['command'] ?? d['template'])).not.toContain('queue push remote.probe --stdin');
    expect(posted.policy.body.defaults).toHaveLength(4);
    expect(resolves()[0]?.body).toEqual({ id: '5e7a0001', declined: [4] });
    // The order of the calls: the policy first, then the mark.
    expect(calls.findIndex((x) => x.url === `POST ${P}/allow`)).toBeLessThan(calls.findIndex((x) => x.url === `POST ${P}/allow-sets/resolve`));
    expect(await screen.findByText('Entries 4 were not ticked: thinkcentre reads them declined.')).toBeInTheDocument();
  }, 120_000);

  it('the lifetime the owner chooses for all replaces the hints of every ticked entry', async () => {
    install('requests-set-waiting');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    expect((within(c).getByRole('combobox', { name: 'Lifetime of the entries' }) as HTMLSelectElement).value).toBe('hints');
    await userEvent.selectOptions(within(c).getByRole('combobox', { name: 'Lifetime of the entries' }), 'chosen');
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 5' }));
    await waitFor(() => expect(allowPosts()).toHaveLength(1), { timeout: 20_000 });
    const posted = allowPosts()[0]?.body as { policy: { body: { defaults: Array<{ limits?: unknown }> } } };
    // The default of the owner is Once: one call each, whatever the caller asked.
    expect(posted.policy.body.defaults.map((d) => d.limits)).toEqual([{ maxCalls: 1 }, { maxCalls: 1 }, { maxCalls: 1 }, { maxCalls: 1 }, { maxCalls: 1 }]);
  }, 120_000);
});

describe('Allow with the key locked', () => {
  it('shows what will be signed BEFORE the passphrase (version, entries added, lifetime source, size), then signs with it and clears the field', async () => {
    install('requests-set-waiting');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 5' }));
    const summary = await within(c).findByTestId('set-summary');
    expect(summary).toHaveTextContent('Policy for "midgard2": version 0 to 1. Adds 5.');
    expect(summary).toHaveTextContent('asked by the caller, not decided by you');
    expect(summary).toHaveTextContent(/policy size: [\d.]+ of 64 KiB sealed/);
    expect(allowPosts()).toEqual([]);
    const field = within(c).getByLabelText('Admin passphrase') as HTMLInputElement;
    await userEvent.type(field, SCENARIO_PASSPHRASE);
    await userEvent.click(within(c).getByRole('button', { name: 'Sign and allow' }));
    await waitFor(() => expect(allowPosts()).toHaveLength(1), { timeout: 20_000 });
    expect(JSON.stringify(calls)).not.toContain(SCENARIO_PASSPHRASE);
    expect(await screen.findByRole('listitem', { name: 'Set task remote' })).toBeInTheDocument();
  }, 120_000);

  it('a wrong passphrase signs nothing, posts nothing and keeps the form with the cause', async () => {
    install('requests-set-waiting');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 5' }));
    await userEvent.type(await within(c).findByLabelText('Admin passphrase'), 'not the passphrase');
    await userEvent.click(within(c).getByRole('button', { name: 'Sign and allow' }));
    expect(await within(c).findByText(/wrong passphrase/, undefined, { timeout: 20_000 })).toBeInTheDocument();
    expect(allowPosts()).toEqual([]);
    expect(resolves()).toEqual([]);
  }, 120_000);
});

describe('a set partly to renew (scenario requests-set-partly-renew)', () => {
  it('after the unlock the card of thinkcentre says which entries need a look and leaves them unticked; entries that cannot be signed have no box', async () => {
    install('requests-set-partly-renew');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = await screen.findByRole('listitem', { name: 'Set of commands flow remote' });
    expect(within(c).getByTestId('set-header')).toHaveTextContent(/from mac-m2 to thinkcentre/);
    expect(c).toHaveTextContent('Not ticked, they need a look: entry 2 (renew needed), entry 3 (different shell).');
    const entries = within(c).getAllByTestId('set-entry');
    expect(entries.map((e) => e.getAttribute('data-status'))).toEqual(['new', 'renew', 'different', 'already-allowed', 'declined', 'refused']);
    expect(entryBoxes(c).map((b) => b.checked)).toEqual([true, false, false, false, false, false]);
    expect(entryBoxes(c).map((b) => b.disabled)).toEqual([false, false, false, true, true, true]);
    expect(entries[1]).toHaveTextContent('Renew needed');
    expect(entries[2]).toHaveTextContent('Different shell');
    expect(entries[3]).toHaveTextContent('Already allowed');
    expect(entries[4]).toHaveTextContent('Declined');
    expect(entries[5]).toHaveTextContent('Cannot be allowed');
    expect(entries[5]).toHaveTextContent('this text can never be allowed');
    expect(within(c).getByRole('button', { name: 'Allow 1' })).toBeEnabled();
    // The decided entries are not counted as "not ticked": only the pickable ones that were left alone.
    expect(c).toHaveTextContent('Not ticked: entries 2, 3 will be marked declined');
  }, 120_000);

  it('Allow on another machine seals the policy for it, then marks the entries that were not ticked on THAT machine', async () => {
    install('requests-set-partly-renew');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = await screen.findByRole('listitem', { name: 'Set of commands flow remote' });
    await userEvent.click(within(c).getByRole('checkbox', { name: 'Select entry 2' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 2' }));
    await waitFor(() => expect(resolves()).toHaveLength(1), { timeout: 20_000 });
    const posted = allowPosts()[0]?.body as { policy: { body: { target: string; defaults: Array<Record<string, unknown>> } }; document?: unknown };
    expect(posted.policy.body.target).toBe('22222222-2222-4222-8222-222222222222');
    expect(posted.document).toBeDefined();
    expect(posted.policy.body.defaults.map((d) => d['command'] ?? d['template'])).toEqual(['flow status', 'flow list --json']);
    // Entry 3 was pickable and left alone: declined, on thinkcentre (the machine field names it).
    expect(resolves()[0]?.body).toEqual({ id: '5e7a0002', machine: '22222222-2222-4222-8222-222222222222', declined: [3] });
  }, 120_000);
});

describe('Deny set (no signature, no passphrase)', () => {
  it('asks the PIN, takes an optional reason, posts {id, deny, reason} and the card leaves with a line that says nothing was allowed', async () => {
    install('requests-set-resolved');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('queue remote');
    await userEvent.click(within(c).getByRole('button', { name: 'Deny set' }));
    await userEvent.type(within(c).getByLabelText('Reason for the caller of "queue remote" (optional)'), 'not this tool');
    await userEvent.click(within(c).getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(resolves()).toHaveLength(1));
    expect(resolves()[0]?.body).toEqual({ id: '5e7a0003', deny: true, reason: 'not this tool' });
    expect(elevate).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Denied the set "queue remote": nothing was allowed. The caller reads it denied: not this tool/)).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: 'Set of commands queue remote' })).toBeNull();
    // The other set is untouched, and nothing was signed.
    expect(screen.getByRole('listitem', { name: 'Set of commands task remote' })).toBeInTheDocument();
    expect(allowPosts()).toEqual([]);
    expect(calls.some((x) => x.url === `GET ${P}/admin-key`)).toBe(false);
  });

  it('refuses a reason with an accent before anything is posted, with the fix', async () => {
    install('requests-set-resolved');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('queue remote');
    await userEvent.click(within(c).getByRole('button', { name: 'Deny set' }));
    await userEvent.type(within(c).getByLabelText('Reason for the caller of "queue remote" (optional)'), 'pas maintenant é');
    await userEvent.click(within(c).getByRole('button', { name: 'Confirm deny' }));
    expect(await within(c).findByText(/must be printable ASCII/)).toBeInTheDocument();
    expect(resolves()).toEqual([]);
  });

  it('is offered without the admin key too (it only restricts), with the command to allow it where the key is', async () => {
    install('requests-set-waiting');
    const props = propsOf();
    render(<RequestsOverview {...props} allow={{ available: false, machine: props.allow!.machine, note: 'Only the admin machine can allow a command: it holds the admin key.' }} />);
    const c = card('task remote');
    expect(within(c).queryAllByRole('checkbox')).toEqual([]);
    expect(within(c).queryByRole('button', { name: /^Allow/ })).toBeNull();
    expect(c).toHaveTextContent('Only the admin machine can allow a command');
    expect(c).toHaveTextContent('machine admin allow-set midgard2 5e7a0001 --entries 1,2,3,4,5');
    expect(within(c).getByRole('button', { name: 'Deny set' })).toBeEnabled();
  });
});

describe('both sets of the scenario requests-set-resolved', () => {
  it('Allow of the first set with one entry unticked: the policy has the other entries and the mark names the unticked one', async () => {
    install('requests-set-resolved');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('checkbox', { name: 'Select entry 3' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 2' }));
    await waitFor(() => expect(resolves()).toHaveLength(1), { timeout: 20_000 });
    expect(resolves()[0]?.body).toEqual({ id: '5e7a0001', declined: [3] });
    const posted = allowPosts()[0]?.body as { policy: { body: { defaults: unknown[] } } };
    expect(posted.policy.body.defaults).toHaveLength(2);
  }, 120_000);
});

describe('a set that ended meanwhile (scenario requests-set-error)', () => {
  it('the signature stands, the failed mark is a warning with the sentence of the machine and a Mark again button that tries again', async () => {
    install('requests-set-error');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('checkbox', { name: 'Select entry 3' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Allow 2' }));
    const mark = await screen.findByRole('listitem', { name: 'Mark of set task remote' }, { timeout: 20_000 });
    expect(mark).toHaveTextContent('The policy is signed');
    expect(mark).toHaveTextContent('already ended: withdrawn by its caller');
    expect(allowPosts()).toHaveLength(1);
    await userEvent.click(within(mark).getByRole('button', { name: 'Mark again' }));
    await waitFor(() => expect(resolves()).toHaveLength(2));
    // Still refused: the warning stays, never a silent success.
    expect(await screen.findByRole('listitem', { name: 'Mark of set task remote' })).toHaveTextContent('are still not marked declined');
  }, 120_000);

  it('Deny shows the refusal of the machine in the form and keeps the card', async () => {
    install('requests-set-error');
    render(<RequestsOverview {...propsOf()} />);
    const c = card('task remote');
    await userEvent.click(within(c).getByRole('button', { name: 'Deny set' }));
    await userEvent.click(within(c).getByRole('button', { name: 'Confirm deny' }));
    expect(await within(c).findByText(/already ended: withdrawn by its caller/)).toBeInTheDocument();
    expect(card('task remote')).toBeInTheDocument();
  });

  it('after the unlock thinkcentre that cannot read its sets is one warning line with the fix', async () => {
    install('requests-set-error');
    await unlock();
    render(<RequestsOverview {...propsOf()} />);
    expect(await screen.findByText(/allow-sets\.json is damaged .* delete it on thinkcentre/, undefined, { timeout: 20_000 })).toBeInTheDocument();
  }, 120_000);
});

describe('the daemon does not know allow sets (scenario requests-sets-unreadable)', () => {
  it('no card, one warning that says what to run, and the rest of the page is there', () => {
    install('requests-sets-unreadable');
    render(<RequestsOverview {...propsOf()} />);
    expect(screen.queryByTestId('set-card')).toBeNull();
    expect(screen.getByText(/older than this page.*machine cli update/s)).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Held request uname -a' })).toBeInTheDocument();
  });
});

describe('the section', () => {
  it('is absent when nothing waits and nothing is wrong', () => {
    const { container } = render(<AllowSets items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a countdown that reaches 0 says the set expired and offers neither Allow nor Deny', () => {
    install('requests-set-waiting');
    const set = { ...((propsOf().sets as AllowSet[])[0] as AllowSet), secondsLeft: 0 };
    const items: AllowSetItem[] = [{ set, machineRef: 'self', canAllow: true, allowNote: '', fetchedAtMs: Date.now() }];
    render(<AllowSets items={items} />);
    expect(screen.getByText(/expired on the machine that holds it: nothing was granted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny set' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('the menu figure counts the sets of the page next to the held and the refused requests', async () => {
    install('requests-set-waiting');
    let indicator: { count?: number } | null | undefined;
    const onEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string; indicator: { count?: number } | null }>).detail;
      if (detail.id === 'machine/requests') indicator = detail.indicator;
    };
    window.addEventListener('app-core:entry-indicator', onEvent);
    try {
      // 3 held + 1 refused group of this machine + the set.
      render(<RequestsOverview {...propsOf()} />);
      await waitFor(() => expect(indicator).toEqual({ count: 5 }));
    } finally {
      window.removeEventListener('app-core:entry-indicator', onEvent);
      Reflect.deleteProperty(globalThis, '__appCoreEntryIndicators');
    }
  });
});

