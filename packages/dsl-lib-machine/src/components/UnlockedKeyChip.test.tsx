import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { AbExperiments, HeaderActionsProvider, HeaderActionsSlot, PageHeader } from '@wadeck-app/dsl-ui';
import type { UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder, formatClock } from '../lib/adminKeyHolder.js';
import { AdminKeyChip } from './AdminKeyChip.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';

// The admin key chip in the breadcrumb row of the shell: next to the page name (never instead of it), at the right end, with the menu of the
// "keep unlocked for" choice (chosen) and eight proposals of its trigger (A/B test "keychip-trigger", dev only).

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


// The menu of the chip (variant A of the former A/B test "keychip", chosen 2026-12-06): one menu, one click applies and closes, Escape closes and gives the
// focus back, a polite live region says what was applied. The only A/B test left is the TRIGGER of the menu ("keychip-trigger", dev dock of the host).
const TRIGGER = 'Admin key menu';
const ASK = 'Ask every time (from the next unlock)';
const TRIGGER_VARIANTS = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;
const chooseTrigger = (v: string) => window.localStorage.setItem('ab.keychip-trigger', v);

const trigger = () => screen.getByRole('button', { name: TRIGGER });
const openMenu = () => fireEvent.click(trigger());
const item = (name: string) => screen.getByRole('menuitem', { name });
const live = () => screen.getAllByRole('status').map((s) => s.textContent);

describe('the menu', () => {
  it('lists "Unlocked until", Extend, "Keep unlocked for" and its durations with a check on the current one, Ask every time, then Lock now in danger tone', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([`Unlocked until ${clockIn(5 * MIN)}`, 'Extend by 5 min', 'Keep unlocked for', '1 min', '5 min', '15 min', '30 min', '1 h', ASK, 'Lock now']);
    // The two information rows are not actions.
    expect(items[0]).toBeDisabled();
    expect(items[2]).toBeDisabled();
    expect(items[9]).toHaveAttribute('data-danger', 'true');
    expect(items[4]!.querySelector('svg')).not.toHaveClass('invisible');
    expect(items[5]!.querySelector('svg')).toHaveClass('invisible');
    // No label promises an immediate lock but Lock now.
    expect(items.filter((i) => /\bnow\b/i.test(i.textContent ?? '')).map((i) => i.textContent)).toEqual(['Lock now']);
  });

  it('a duration applies at once to the held key, closes the menu and says so (polite live region)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    fireEvent.click(item('15 min'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('15');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 15:00');
    expect(live()).toContain('Locks 15 min after your last signature.');
    expect(screen.getAllByRole('status').find((s) => s.textContent === 'Locks 15 min after your last signature.')).toHaveAttribute('aria-live', 'polite');
  });

  it('"Ask every time" does NOT lock the held key: the chip stays, the check moves, and the live region says it applies from the next unlock', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const expiresAt = adminKeyHolder.snapshot().expiresAt;
    openMenu();
    fireEvent.click(item(ASK));
    expect(adminKeyHolder.keepChoice()).toBe('ask');
    expect(adminKeyHolder.current()).not.toBeNull();
    expect(adminKeyHolder.snapshot().expiresAt).toBe(expiresAt);
    expect(screen.getByTestId('unlocked-key-chip')).toBeInTheDocument();
    expect(live()).toContain(`The passphrase is asked for every signature from the next unlock; the key held now stays unlocked until ${formatClock(expiresAt ?? 0)}.`);
    openMenu();
    expect(item(ASK).querySelector('svg')).not.toHaveClass('invisible');
    expect(item('5 min').querySelector('svg')).toHaveClass('invisible');
  });

  it('Extend by 5 min pushes the lock time once, closes the menu and says so', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    fireEvent.click(item('Extend by 5 min'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(adminKeyHolder.snapshot().expiresAt).toBe(Date.now() + 10 * MIN);
    expect(adminKeyHolder.keepChoice()).toBe('5');
    expect(live().join('|')).toContain(`Extended by 5 min: locks at ${clockIn(10 * MIN)} unless you sign.`);
  });

  it('Lock now is the only immediate lock, one click', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    fireEvent.click(item('Lock now'));
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
  });

  it('Escape closes the menu, changes nothing, and the focus returns to the trigger', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    trigger().focus();
    openMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    advance(50);
    expect(document.activeElement).toBe(trigger());
  });
});

describe.each(TRIGGER_VARIANTS)('trigger %s: what the eight proposals share', (v) => {
  beforeEach(() => chooseTrigger(v));

  it('is ONE named button that opens the menu, with no separate Lock icon beside it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const chip = screen.getByTestId('unlocked-key-chip');
    expect(within(chip).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([TRIGGER]);
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    openMenu();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('is a control with a hover effect and a keyboard focus ring (standard dsl-ui button, theme tokens only)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(trigger().className).toMatch(/hover:bg-/);
    expect(trigger().className).toMatch(/focus-visible:ring-/);
    expect(trigger().className).not.toMatch(/#[0-9a-f]{3,6}|\[rgb|bg-(red|green|blue|gray|slate)-/);
  });

  it('shows the time left and turns amber under 60 seconds', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const chip = screen.getByTestId('unlocked-key-chip');
    // Trigger 5 is an icon: its time is in the tooltip, not in the label.
    const shown = (text: string) => (v === '5' ? undefined : expect(chip).toHaveTextContent(text));
    shown('5:00');
    expect(chip.querySelector('[data-key-state="warning"]')).toBeNull();
    advance(4 * MIN + 1_000);
    shown('0:59');
    expect(chip.querySelector('[data-key-state="warning"]')).not.toBeNull();
  });
});

describe('the menu items give feedback on hover and keyboard focus', () => {
  it('every enabled menu item has a hover AND a focus background from a theme token; Lock now a danger one', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').filter((i) => !(i as HTMLButtonElement).disabled);
    expect(items).toHaveLength(8);
    for (const i of items.slice(0, -1)) {
      expect(i.className).toContain('hover:bg-surface-subtle');
      expect(i.className).toContain('focus:bg-surface-subtle');
    }
    expect(items[items.length - 1]!.className).toContain('hover:bg-danger/10');
    expect(items[items.length - 1]!.className).toContain('focus:bg-danger/10');
  });

  it('the first item takes the keyboard focus when the menu opens and the arrow keys move it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    expect(document.activeElement).toBe(item('Extend by 5 min'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('1 min'));
  });
});

describe('the A/B test is the dev dock of the host, never active elsewhere', () => {
  it('registers ONE row "Key chip trigger" in the dock of the host, with eight variants, and none for the menu (chosen)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const row = screen.getByRole('group', { name: 'Key chip trigger' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent?.charAt(0))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(within(row).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('group', { name: 'Key chip' })).toBeNull();
  });

  it('switching in the dock changes the trigger and is kept (localStorage ab.keychip-trigger)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
    fireEvent.click(within(screen.getByRole('group', { name: 'Key chip trigger' })).getAllByRole('button')[2]!);
    expect(window.localStorage.getItem('ab.keychip-trigger')).toBe('3');
    expect(screen.getByTestId('unlocked-key-chip')).not.toHaveTextContent('Key unlocked');
    openMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('where the host did not enable experiments a stored choice is ignored: the reference trigger (1), no dock', () => {
    chooseTrigger('3');
    render(<Shell abEnabled={false}><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
    expect(screen.queryByTestId('ab-dock')).toBeNull();
  });

  it('without any A/B host (a test, a plain app) the chip is the reference trigger and does not throw', () => {
    chooseTrigger('3');
    render(
      <HeaderActionsProvider>
        <HeaderActionsSlot />
        <AdminKeyChip />
      </HeaderActionsProvider>,
    );
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
    openMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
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
