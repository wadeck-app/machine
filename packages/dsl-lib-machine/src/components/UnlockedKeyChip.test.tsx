import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { AbExperiments, HeaderActionsProvider, HeaderActionsSlot, PageHeader } from '@wadeck-app/dsl-ui';
import type { UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder, formatClock } from '../lib/adminKeyHolder.js';
import { AdminKeyChip } from './AdminKeyChip.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';

// The admin key chip in the breadcrumb row of the shell: next to the page name (never instead of it), at the right end, three variants of the
// "keep unlocked for" choice (A/B test "keychip", dev only): a Save applies the choice, a change alone does not.

const MIN = 60_000;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

function fakeKey(): UnlockedAdminKey {
  let locked = false;
  return {
    privateKey: {} as CryptoKey,
    publicKeyRaw: new Uint8Array(32),
    publicKey: 'pub',
    keyId: 'k'.repeat(32),
    lock() {
      locked = true;
    },
    isLocked: () => locked,
  };
}

// What app-core mounts: the provider, the slot of the breadcrumb row, the A/B host (the dock is the host's, not ours).
function Shell({ children, abEnabled = true }: { children: React.ReactNode; abEnabled?: boolean }) {
  return (
    <AbExperiments enabled={abEnabled}>
      <HeaderActionsProvider>
        <nav aria-label="Breadcrumb">Machine</nav>
        <HeaderActionsSlot />
        {children}
      </HeaderActionsProvider>
    </AbExperiments>
  );
}

const chooseVariant = (v: 'A' | 'B' | 'C') => window.localStorage.setItem('ab.keychip', v);
const unlock = () => act(() => void adminKeyHolder.hold(fakeKey()));
const clockIn = (ms: number) => formatClock(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  adminKeyHolder.reset();
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('the chip next to the page name in the breadcrumb row', () => {
  it('keeps the page name (PageHeader in the trail) and puts the chip after it, at the right end of the row', () => {
    render(
      <Shell>
        <PageHeader title="Machines" placement="trail" />
        <AdminKeyChip />
      </Shell>,
    );
    unlock();
    const slot = screen.getByTestId('header-actions-slot');
    const title = within(slot).getByRole('heading', { name: 'Machines' });
    const chip = within(slot).getByTestId('unlocked-key-chip');
    expect(title.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The chip does not grow and is pushed to the end of the row by flex utilities only (no measuring, no fixed offset).
    expect(chip.className).toContain('shrink-0');
    expect(chip.className).toContain('ml-auto');
    expect(chip.getAttribute('style')).toBeNull();
  });

  it('shows nothing while the key is locked (the page name stays)', () => {
    render(
      <Shell>
        <PageHeader title="Machines" placement="trail" />
        <AdminKeyChip />
      </Shell>,
    );
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Machines' })).toBeInTheDocument();
  });

  it('is shown once even when a second chip is mounted by the page', () => {
    render(
      <Shell>
        <AdminKeyChip />
        <AdminKeyChip />
      </Shell>,
    );
    unlock();
    expect(screen.getAllByTestId('unlocked-key-chip')).toHaveLength(1);
  });

  it('does not render anything where it is written in the page', () => {
    const { container } = render(
      <Shell>
        <section data-testid="page">
          <AdminKeyChip />
        </section>
      </Shell>,
    );
    unlock();
    expect(container.querySelector('[data-testid="page"]')).toBeEmptyDOMElement();
  });
});

describe('variant A (default): chevron button next to the badge opens a popup with a Save', () => {
  it('is the variant used when nothing was chosen, and the badge has no select any more', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    expect(screen.getByRole('button', { name: 'Change how long the key stays unlocked' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens "Keep the key unlocked": the choices, the lock time of the choice, Cancel, Save disabled while nothing changed', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    // The popover is named by its ariaLabel (dsl-ui 444), not only by the heading inside.
    expect(within(dialog).getByRole('heading', { name: 'Keep the key unlocked' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('radio').map((r) => r.getAttribute('aria-label') ?? r.closest('label')?.textContent)).toEqual(['1 min', '5 min', '15 min', '30 min', '1 h', 'Ask every time']);
    expect(within(dialog).getByRole('radio', { name: '5 min' })).toBeChecked();
    expect(within(dialog).getByText(`Locks at ${clockIn(5 * MIN)}`)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('a change alone does nothing: the lock time follows the draft, the holder keeps its choice until Save', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: '1 h' }));
    expect(within(dialog).getByText(`Locks at ${clockIn(60 * MIN)}`)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
  });

  it('Save applies the choice from now, closes the popup and gives the focus back to the trigger', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(3 * MIN);
    const trigger = screen.getByRole('button', { name: 'Change how long the key stays unlocked' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: '1 h' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(adminKeyHolder.keepChoice()).toBe('60');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 60:00');
    advance(50);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
  });

  it('Cancel drops the draft: nothing changes, the next opening starts from the held choice', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
    open();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: '15 min' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    open();
    expect(within(screen.getByRole('dialog')).getByRole('radio', { name: '5 min' })).toBeChecked();
  });

  it('Escape cancels like Cancel and the focus returns to the trigger', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const trigger = screen.getByRole('button', { name: 'Change how long the key stays unlocked' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: '15 min' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    advance(50);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
  });

  it('"Ask every time" says that Save locks the key now, and Save does lock it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Ask every time' }));
    expect(within(dialog).getByText('Saving locks the key now: the passphrase is asked for every signature.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
  });

  it('"Lock now" in the popup and the Lock icon (one click) both lock the key', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(adminKeyHolder.current()).toBeNull();
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Change how long the key stays unlocked' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lock now' }));
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('variant B: the chip is one button that opens a small dialog', () => {
  it('the badge text is the button; the dialog has the same content and Save at the bottom right', () => {
    chooseVariant('B');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.queryByRole('button', { name: 'Change how long the key stays unlocked' })).toBeNull();
    const trigger = screen.getByRole('button', { name: /^Key unlocked 5:00$/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('radio', { name: '5 min' })).toBeChecked();
    expect(within(dialog).getByText(`Locks at ${clockIn(5 * MIN)}`)).toBeInTheDocument();
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('radio', { name: '1 h' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(adminKeyHolder.keepChoice()).toBe('60');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 60:00');
    advance(50);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Key unlocked 60:00$/ }));
  });

  it('Escape and Cancel change nothing; the Lock icon stays one click', () => {
    chooseVariant('B');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: /^Key unlocked/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: '15 min' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: /^Key unlocked/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(adminKeyHolder.current()).toBeNull();
  });
});

describe('variant C: a settings icon opens a popup with a select and a Save', () => {
  it('shows the sentence of the choice, a change alone does nothing, Save restarts the countdown', () => {
    chooseVariant('C');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(3 * MIN);
    const trigger = screen.getByRole('button', { name: 'Key unlocked settings' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    expect(within(dialog).getByText('The key locks 5 min after your last signature.')).toBeInTheDocument();
    const select = within(dialog).getByLabelText('Keep unlocked for') as HTMLSelectElement;
    expect(select.value).toBe('5');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(select, { target: { value: '60' } });
    expect(within(dialog).getByText('The key locks 1 h after your last signature.')).toBeInTheDocument();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 2:00');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(adminKeyHolder.keepChoice()).toBe('60');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 60:00');
    expect(screen.queryByRole('dialog')).toBeNull();
    advance(50);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Key unlocked settings' }));
  });

  it('Escape cancels, and the Lock icon stays one click', () => {
    chooseVariant('C');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Key unlocked settings' }));
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Keep unlocked for'), { target: { value: '15' } });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(adminKeyHolder.current()).toBeNull();
  });
});

describe('the A/B test is the dev dock of the host, never active elsewhere', () => {
  it('registers one row "Key chip" in the dock of the host, with the three variants and A first', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const row = screen.getByRole('group', { name: 'Key chip' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent?.charAt(0))).toEqual(['A', 'B', 'C']);
    expect(within(row).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('switching in the dock changes the chip and is kept (localStorage ab.keychip)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(within(screen.getByRole('group', { name: 'Key chip' })).getAllByRole('button')[2]!);
    expect(window.localStorage.getItem('ab.keychip')).toBe('C');
    expect(screen.getByRole('button', { name: 'Key unlocked settings' })).toBeInTheDocument();
  });

  it('where the host did not enable experiments a stored choice is ignored: variant A, no dock', () => {
    chooseVariant('C');
    render(<Shell abEnabled={false}><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByRole('button', { name: 'Change how long the key stays unlocked' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Key unlocked settings' })).toBeNull();
    expect(screen.queryByTestId('ab-dock')).toBeNull();
  });

  it('without any A/B host (a test, a plain app) the chip is variant A and does not throw', () => {
    chooseVariant('B');
    render(
      <HeaderActionsProvider>
        <HeaderActionsSlot />
        <AdminKeyChip />
      </HeaderActionsProvider>,
    );
    unlock();
    expect(screen.getByRole('button', { name: 'Change how long the key stays unlocked' })).toBeInTheDocument();
  });
});

describe('the dialog bar says no passphrase is needed while the chip is shown', () => {
  it('AdminKeyChip counts as the indicator of the page', () => {
    render(
      <Shell>
        <AdminKeyChip />
        <UnlockedKeyBar />
      </Shell>,
    );
    unlock();
    expect(screen.getByText('No passphrase needed: the admin key is unlocked in this page.')).toBeInTheDocument();
    expect(screen.getAllByText(/key unlocked/i)).toHaveLength(1);
  });
});
