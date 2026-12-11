import { render, screen, waitFor, within } from '@testing-library/react';
import { variantOf } from '../lib/variants.testUtil.js';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryMachine } from '../lib/approvalResult.js';
import { describeOutcome, type OutcomeInput } from '../lib/deliveryOutcome.js';
import { OutcomeDialog } from './OutcomeDialog.js';

// The shared result dialog (admin-ui.md, "Result and progress UX", UX review 7): ONE sentence, coloured only when something needs attention; a plain list of the machines
// that need attention; [Close] and the primary [Retry delivery] when the page can retry; the raw report behind "Details", only when the list has a line.

const RETRY = 'machine admin distribute 22222222-2222-4222-8222-222222222222';
const m = (over: Partial<DeliveryMachine>): DeliveryMachine => ({ uuid: 'u', name: 'server', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do', ...over });
const waiting = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => m({ uuid: 'w', name: 'nas', state: 'inbox', code: 'unreachable', reason: 'offline', next: 'installs by itself when it is back, nothing to do', ...over });
const refused = (over: Partial<DeliveryMachine> = {}): DeliveryMachine => m({ uuid: 'r', name: 'desktop', state: 'inbox', code: 'refused', reason: 'refused', next: 'nothing to do', ...over });
const failedMachine = m({ uuid: 'f', name: 'laptop', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`${RETRY}\`` });
const REPORT = `[error] laptop (x): peer document not stored: relay down\n[warn] the approval stands: nothing was undone. Run \`${RETRY}\` to send what is missing`;

const COLOURED = '[class*="bg-success"], [class*="bg-info"], [class*="bg-warning"], [class*="bg-danger"], [class*="text-success"], [class*="text-danger"]';
const coloured = (): HTMLElement[] => Array.from(screen.getByRole('dialog').querySelectorAll<HTMLElement>(COLOURED));

const show = (input: Partial<OutcomeInput> & Pick<OutcomeInput, 'machines'>, props: { onRetry?: () => Promise<void>; text?: string; commandNote?: string; onClose?: () => void } = {}) => {
  const { onRetry, text = REPORT, commandNote, onClose = vi.fn() } = props;
  const outcome = describeOutcome({ status: 'delivered', retry: onRetry !== undefined, retryCommand: RETRY, ...(commandNote === undefined ? {} : { commandNote }), ...input });
  return render(<OutcomeDialog title="laptop revoked" outcome={outcome} text={text} retryCommand={RETRY} {...(commandNote === undefined ? {} : { commandNote })} {...(onRetry === undefined ? {} : { onRetry })} onClose={onClose} />);
};

describe('a fully delivered result', () => {
  it('is one plain sentence: no colour at all, no list, no details, only Close', () => {
    show({ machines: [m({}), m({ uuid: 'b', name: 'mac' })] });
    expect(screen.getByRole('dialog', { name: 'laptop revoked' })).toBeInTheDocument();
    expect(screen.getByText('All 2 machines took the documents.')).toBeInTheDocument();
    expect(coloured()).toEqual([]);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button', { name: /details/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('Close is the default focus and calls onClose', async () => {
    const onClose = vi.fn();
    show({ machines: [m({})] }, { onClose });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the Close button is inside the dialog', () => {
    show({ machines: [m({})] });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toContainElement(screen.getByRole('button', { name: 'Close' }));
  });
});

describe('a machine that waits in the relay inbox', () => {
  it('is named in the sentence, in plain text with no colour and no list; never "offline" or "when it is back"', () => {
    show({ machines: [m({}), waiting()] });
    expect(coloured()).toEqual([]);
    expect(screen.queryByRole('list')).toBeNull();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('nas');
    expect(dialog).toHaveTextContent('no direct connection when sent');
    expect(dialog).toHaveTextContent('next check');
    expect(dialog.textContent).not.toMatch(/offline|when it is back/i);
    expect(screen.queryByRole('button', { name: /details/i })).toBeNull();
  });
});

describe('a machine that needs attention', () => {
  it('a refusal: ONE warning Notice, one plain line "<machine> refused the documents (<cause>)", never "waiting"', () => {
    show({ machines: [m({}), refused({ cause: 'the registration expired' })] }, { onRetry: vi.fn(async () => undefined) });
    expect(coloured()).toHaveLength(1);
    expect(variantOf(coloured()[0] as HTMLElement)).toBe('warning');
    const item = within(screen.getByRole('list', { name: 'Machines that need attention' })).getByRole('listitem');
    expect(item).toHaveTextContent('desktop refused the documents (the registration expired).');
    expect(item).toHaveTextContent('Retry delivery');
    expect(screen.getByRole('dialog').textContent).not.toMatch(/waiting|offline/i);
  });

  it('a refusal without the cause says where to read it, and Details has the raw report', async () => {
    show({ machines: [m({}), refused()] });
    expect(screen.getByRole('listitem')).toHaveTextContent('refused the documents (the cause is in Details)');
    expect(screen.queryByText(/relay down/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/relay down/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('nothing delivered: ONE danger Notice, still one coloured element', () => {
    show({ status: 'partial', machines: [failedMachine, { ...failedMachine, uuid: 'g', name: 'pi' }] });
    expect(coloured()).toHaveLength(1);
    expect(variantOf(within(screen.getByRole('dialog')).getByRole('alert'))).toBe('danger');
  });

  it('without a page retry the fix is the terminal command in monospace, with no backticks, once, and Copy command in the footer', async () => {
    show({ status: 'partial', machines: [m({}), failedMachine] });
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(RETRY)).toBeInTheDocument();
    expect(item.textContent).not.toContain('`');
    expect(screen.queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(writeText).toHaveBeenCalledWith(RETRY);
    expect(await screen.findByText('Command copied.')).toBeInTheDocument();
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(await screen.findByText(/Could not copy/)).toBeInTheDocument();
  });

  it('a note about an odd command (why the same name twice) is shown with the command', () => {
    show({ status: 'partial', machines: [m({}), failedMachine], commandNote: 'Giving the same name twice sends the documents again; nothing is renamed.' });
    expect(screen.getByRole('listitem')).toHaveTextContent('Giving the same name twice sends the documents again; nothing is renamed.');
  });

  it('the daemon could not be asked: one danger Notice and ONE line', () => {
    show({ status: 'failed', machines: [] }, { onRetry: vi.fn(async () => undefined) });
    expect(coloured()).toHaveLength(1);
    expect(variantOf(coloured()[0] as HTMLElement)).toBe('danger');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('Retry delivery', () => {
  const retryable = { status: 'partial' as const, machines: [m({}), failedMachine] };

  it('is the primary button of the footer, calls the retry once and has no passphrase field', async () => {
    const onRetry = vi.fn(async () => undefined);
    show(retryable, { onRetry });
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText(/passphrase/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
  });

  it('is busy while the retry runs: no second send', async () => {
    let finish: () => void = () => undefined;
    const onRetry = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    show(retryable, { onRetry });
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(screen.getByRole('button', { name: /Retry delivery/ })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: /Retry delivery/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeEnabled());
  });

  it('a retry that fails says why as an alert, and the button is usable again', async () => {
    const onRetry = vi.fn(async () => { throw new Error('the daemon holds nothing to retry for this machine (it restarted)'); });
    show(retryable, { onRetry });
    await userEvent.click(screen.getByRole('button', { name: 'Retry delivery' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('the daemon holds nothing to retry for this machine (it restarted)');
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeEnabled();
  });

  it('the terminal command is in the details only (folded), with Copy command, once', async () => {
    show(retryable, { onRetry: vi.fn(async () => undefined), commandNote: 'The same name twice is the CLI form.' });
    expect(document.body.textContent).not.toContain(RETRY);
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(RETRY)).toBeInTheDocument();
    expect(screen.getByText(/same name twice is the CLI form/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
  });
});


describe('an OFFLINE machine (no relay keeps the documents)', () => {
  const offline = (over: Partial<DeliveryMachine> = {}): DeliveryMachine =>
    m({ uuid: 'o', name: 'laptop', state: 'offline', code: 'unreachable', reason: 'signed and recorded here, not delivered yet', next: 'laptop cannot be reached', ...over });

  it('is a warning sentence, one row with an Offline Badge, the machine named and the exact fix, and Retry delivery is offered', () => {
    show({ machines: [m({}), offline()] }, { onRetry: vi.fn(async () => undefined) });
    expect(screen.getByRole('dialog')).toHaveTextContent('1 machine took the documents; laptop is offline: signed and recorded here, not delivered yet.');
    const item = within(screen.getByRole('list', { name: 'Machines that need attention' })).getByRole('listitem');
    expect(within(item).getByText('Offline')).toBeInTheDocument();
    expect(item).toHaveTextContent('laptop is offline: signed and recorded here, not delivered yet.');
    expect(item).toHaveTextContent('Use "Retry delivery" while it is online.');
    expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('without a page retry the terminal command is the fix and Copy command is offered', () => {
    show({ machines: [offline()] });
    expect(screen.getByRole('listitem')).toHaveTextContent(`Run ${RETRY} in a terminal while it is online.`);
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
  });
});
