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
// "keep unlocked for" choice (chosen), the trigger (chosen: the filled chip) and five proposals of how the time is drawn (A/B test "keychip-time", dev only).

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
// focus back, a polite live region says what was applied. The only A/B test left is how the TIME is drawn ("keychip-time", dev dock of the host).
const TRIGGER = /^Admin key menu/;
const ASK = 'Ask every time (from the next unlock)';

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
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked 15:00');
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

describe('the trigger of the menu (the filled chip, chosen)', () => {
  it('is ONE named button that opens the menu, with no separate Lock icon beside it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const chip = screen.getByTestId('unlocked-key-chip');
    expect(within(chip).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Admin key menu, locks in 5 min 0 s']);
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    openMenu();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('is a control with a hover effect and a keyboard focus ring (standard dsl-ui button, theme tokens only), filled with the primary colour', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(trigger().className).toMatch(/hover:bg-/);
    expect(trigger().className).toMatch(/focus-visible:ring-/);
    expect(trigger().className).toMatch(/bg-\[var\(--color-primary-solid\)\]/);
    expect(trigger().className).not.toMatch(/#[0-9a-f]{3,6}|\[rgb|bg-(red|green|blue|gray|slate)-/);
  });

  it('shows the time left and the warning state under 60 seconds', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const chip = screen.getByTestId('unlocked-key-chip');
    expect(chip).toHaveTextContent('Unlocked 5:00');
    expect(chip.querySelector('[data-key-state="warning"]')).toBeNull();
    advance(4 * MIN + 1_000);
    expect(chip).toHaveTextContent('Unlocked 0:59');
    expect(chip.querySelector('[data-key-state="warning"]')).not.toBeNull();
  });
});

// The time of the chip (A/B test "keychip-time", five proposals). In every one: the width never changes between two updates, the accessible name holds the
// exact time when it is read, and a stepped variant is drawn again at its step boundary only (never every second).
const TIME_VARIANTS = ['A', 'B', 'C', 'D', 'E'] as const;
const chooseTime = (v: string) => window.localStorage.setItem('ab.keychip-time', v);
const timeBox = () => screen.getByTestId('key-time');
const nameOf = () => trigger().getAttribute('aria-label');

describe('the time of the chip: every proposal keeps the width of the chip', () => {
  it.each(TIME_VARIANTS)('variant %s: the reserved width is the same from the unlock to the last second, and the time is in the monospace token with tabular figures', (v) => {
    chooseTime(v);
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const widths = new Set<string>();
    expect(timeBox().className).toContain('tabular-nums');
    expect(timeBox().style.fontFamily).toMatch(/monospace/);
    expect(timeBox().className).not.toContain('font-mono');
    for (let i = 0; i < 300; i += 1) {
      widths.add(timeBox().style.minWidth);
      advance(1_000);
      if (screen.queryByTestId('unlocked-key-chip') === null) {
        break;
      }
    }
    expect(widths.size).toBe(1);
    expect([...widths][0]).toMatch(/^(\d+ch|calc\(\d+ch \+ 0\.5rem\))$/);
  });

  it('a key held for an hour reserves the width of its longest text once and keeps it', () => {
    chooseTime('A');
    render(<Shell><AdminKeyChip /></Shell>);
    adminKeyHolder.setKeep('60');
    unlock();
    const first = timeBox().style.minWidth;
    expect(first).toBe('5ch');
    advance(51 * MIN);
    expect(timeBox()).toHaveTextContent('9:00');
    expect(timeBox().style.minWidth).toBe(first);
  });
});

describe('the time of the chip: what each proposal shows', () => {
  it('A: the exact time, every second', () => {
    chooseTime('A');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox()).toHaveTextContent('5:00');
    advance(1_000);
    expect(timeBox()).toHaveTextContent('4:59');
  });

  it('B: steps of 30 s, rounded UP, with a ~', () => {
    chooseTime('B');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox()).toHaveTextContent('~5:00');
    advance(29_999);
    expect(timeBox()).toHaveTextContent('~5:00');
    advance(1);
    expect(timeBox()).toHaveTextContent('~4:30');
  });

  it('C: whole minutes, rounded UP, with a ~', () => {
    chooseTime('C');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox()).toHaveTextContent('~5 min');
    advance(59_999);
    expect(timeBox()).toHaveTextContent('~5 min');
    advance(1);
    expect(timeBox()).toHaveTextContent('~4 min');
  });

  it('D: minutes, then "<1 min" in the warning colour, and the warning state starts at 59.999 s', () => {
    chooseTime('D');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox()).toHaveTextContent('5 min');
    expect(timeBox().className).not.toContain('text-warning');
    expect(timeBox().className).not.toContain('bg-surface');
    advance(4 * MIN);
    expect(timeBox()).toHaveTextContent('1 min');
    expect(screen.getByTestId('unlocked-key-chip').querySelector('[data-key-state="warning"]')).toBeNull();
    advance(1);
    expect(timeBox()).toHaveTextContent('<1 min');
    expect(timeBox().className).toContain('text-warning');
    // On the filled chip a warning-coloured text alone is unreadable (orange on orange): it sits on a surface-coloured pill.
    expect(timeBox().className).toContain('bg-surface');
    expect(screen.getByTestId('unlocked-key-chip').querySelector('[data-key-state="warning"]')).not.toBeNull();
  });

  it('E: no number but a bar that drains, and the exact countdown in the last minute only', () => {
    chooseTime('E');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox().textContent).toBe('');
    const fill = () => (screen.getByTestId('key-time-bar').lastElementChild as HTMLElement).style.width;
    expect(fill()).toBe('100%');
    advance(2 * MIN + 30_000);
    expect(fill()).toBe('50%');
    advance(MIN + 45_000);
    expect(timeBox()).toHaveTextContent('0:45');
    expect(screen.queryByTestId('key-time-bar')).toBeNull();
    advance(1_000);
    expect(timeBox()).toHaveTextContent('0:44');
  });
});

describe('the time of the chip: the accessible name holds the exact time when it is read', () => {
  it.each(TIME_VARIANTS)('variant %s: focusing the chip reads the clock again, so the name is exact even between two steps', (v) => {
    chooseTime(v);
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(nameOf()).toBe('Admin key menu, locks in 5 min 0 s');
    advance(7_000);
    act(() => trigger().focus());
    expect(nameOf()).toBe('Admin key menu, locks in 4 min 53 s');
    advance(51_000);
    act(() => void fireEvent.pointerEnter(trigger().parentElement!));
    expect(nameOf()).toBe('Admin key menu, locks in 4 min 2 s');
  });

  it('under a minute the name says seconds only', () => {
    chooseTime('C');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(4 * MIN + 15_000);
    act(() => trigger().focus());
    expect(nameOf()).toBe('Admin key menu, locks in 45 s');
  });
});

describe('the time of the chip: the redraw rate matches the proposal (fake timers)', () => {
  // Every redraw of the chip writes something (the exact name, the time or the bar): no mutation means no redraw.
  const mutationsDuring = (ms: number): number => {
    const root = screen.getByTestId('unlocked-key-chip');
    const observer = new MutationObserver(() => undefined);
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    advance(ms);
    const count = observer.takeRecords().length;
    observer.disconnect();
    return count;
  };

  it('A redraws every second', () => {
    chooseTime('A');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(mutationsDuring(1_000)).toBeGreaterThan(0);
    expect(mutationsDuring(1_000)).toBeGreaterThan(0);
  });

  it.each([
    ['B', 29_000],
    ['C', 59_000],
    ['D', 59_000],
    ['E', 29_000],
  ] as const)('%s does not redraw inside its first step (%i ms of quiet)', (v, quiet) => {
    chooseTime(v);
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    // The unlock itself is a draw; the quiet window starts after it and ends before the first boundary.
    advance(500);
    expect(mutationsDuring(quiet - 1_000)).toBe(0);
  });

  it('B redraws once per 30 s step, not once per second', () => {
    chooseTime('B');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    let redraws = 0;
    for (let s = 0; s < 120; s += 1) {
      redraws += mutationsDuring(1_000) > 0 ? 1 : 0;
    }
    // 120 s of a 5 min key: 4 steps of 30 s.
    expect(redraws).toBe(4);
  });

  it('E redraws every second only in the last minute', () => {
    chooseTime('E');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(4 * MIN + 1_000);
    expect(mutationsDuring(1_000)).toBeGreaterThan(0);
    expect(mutationsDuring(1_000)).toBeGreaterThan(0);
  });

  it('a stepped variant leaves no timer of its own behind when the key locks', () => {
    chooseTime('C');
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    act(() => void adminKeyHolder.lock());
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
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
  it('registers ONE row "Key chip time" in the dock of the host, with five variants, and none for the menu or the trigger (chosen)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const row = screen.getByRole('group', { name: 'Key chip time' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent?.charAt(0))).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(within(row).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('group', { name: 'Key chip' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Key chip trigger' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Allow card' })).toBeNull();
  });

  it('switching in the dock changes the time and is kept (localStorage ab.keychip-time)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked 5:00');
    fireEvent.click(within(screen.getByRole('group', { name: 'Key chip time' })).getAllByRole('button')[2]!);
    expect(window.localStorage.getItem('ab.keychip-time')).toBe('C');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked ~5 min');
    openMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('where the host did not enable experiments a stored choice is ignored: the reference A, no dock', () => {
    chooseTime('C');
    render(<Shell abEnabled={false}><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked 5:00');
    expect(screen.queryByTestId('ab-dock')).toBeNull();
  });

  it('without any A/B host (a test, a plain app) the chip is the reference A and does not throw', () => {
    chooseTime('C');
    render(
      <HeaderActionsProvider>
        <HeaderActionsSlot />
        <AdminKeyChip />
      </HeaderActionsProvider>,
    );
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked 5:00');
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
    expect(screen.getAllByTestId('key-time')).toHaveLength(1);
  });
});
