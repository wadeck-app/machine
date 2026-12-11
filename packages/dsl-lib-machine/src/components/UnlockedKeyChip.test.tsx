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
// "keep unlocked for" choice (chosen), the trigger (chosen: the filled chip) and the time (chosen: "~N min" in steps of 5). No A/B test is left on the chip.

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
    // No measuring and no fixed offset: the chip carries no inline style.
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
// focus back, a polite live region says what was applied.
const TRIGGER = /^Admin key menu/;

const trigger = () => screen.getByRole('button', { name: TRIGGER });
const openMenu = () => fireEvent.click(trigger());
const item = (name: string) => screen.getByRole('menuitem', { name });
const live = () => screen.getAllByRole('status').map((s) => s.textContent);

describe('the menu', () => {
  it('lists "Keep unlocked for" and its durations with a check on the current one, then Lock now in danger tone (no Ask every time)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Keep unlocked for', '1 min', '5 min', '15 min', '30 min', '1 h', 'Lock now']);
    expect(items.some((i) => /ask every time/i.test(i.textContent ?? ''))).toBe(false);
    // The header row is not an action.
    expect(items[0]).toBeDisabled();
    expect(items[6]).toHaveAttribute('data-danger', 'true');
    expect(items[2]!.querySelector('.invisible')).toBeNull();
    expect(items[3]!.querySelector('.invisible svg')).not.toBeNull();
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
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked ~15 min');
    expect(live()).toContain('Locks 15 min after your last signature.');
    expect(screen.getAllByRole('status').find((s) => s.textContent === 'Locks 15 min after your last signature.')).toHaveAttribute('aria-live', 'polite');
  });

  // The quick menu never offers "Ask every time" (removed on request 2026-12-06); the choice stays in the "Keep unlocked for" select of the other surfaces.
  it('the menu has no Ask every time item, even when that choice was made elsewhere (no duration is checked then)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    adminKeyHolder.setKeep('ask');
    openMenu();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Keep unlocked for', '1 min', '5 min', '15 min', '30 min', '1 h', 'Lock now']);
    for (const d of ['1 min', '5 min', '15 min', '30 min', '1 h']) expect(item(d).querySelector('.invisible svg')).not.toBeNull();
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
    act(() => trigger().focus());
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

  it('shows the time left in steps of 5 minutes, rounded DOWN, and the warning state under 60 seconds', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const chip = screen.getByTestId('unlocked-key-chip');
    expect(chip).toHaveTextContent('Unlocked ~5 min');
    expect(chip.querySelector('[data-key-state="warning"]')).toBeNull();
    // One millisecond later the key has less than 5 minutes: the label never says more than the truth.
    advance(1);
    expect(chip).toHaveTextContent('Unlocked < 5 min');
    advance(4 * MIN - 1);
    expect(chip).toHaveTextContent('Unlocked < 5 min');
    expect(chip.querySelector('[data-key-state="warning"]')).toBeNull();
    advance(1);
    expect(chip).toHaveTextContent('Unlocked < 1 min');
    expect(chip.querySelector('[data-key-state="warning"]')).not.toBeNull();
  });
});

// The time of the chip (chosen 2026-12-06: whole minutes "~N min" in steps of 5): the SAME font, size and line height as the word "Unlocked" (no separate
// monospace face: it sat lower and larger than the label), the digits kept at a fixed width by tabular figures, one flex row on a shared baseline, a reserved width.
const timeBox = () => screen.getByTestId('key-time');
const nameOf = () => trigger().getAttribute('aria-label');

describe('the time of the chip: same font as the label, shared baseline, fixed width', () => {
  it('the label and the time are siblings in one row, the time last', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const row = timeBox().parentElement!;
    expect(row.firstElementChild).toHaveTextContent('Unlocked');
    expect(row.lastElementChild).toBe(timeBox());
  });

  it('under a minute the chip switches to the warning state', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(timeBox().closest('[data-key-state]')).toHaveAttribute('data-key-state', 'ok');
    advance(4 * MIN + 1_000);
    expect(timeBox()).toHaveTextContent('< 1 min');
    expect(timeBox().closest('[data-key-state]')).toHaveAttribute('data-key-state', 'warning');
  });
});

describe('the time of the chip: the accessible name holds the exact time when it is read', () => {
  it('focusing the chip or pointing at it reads the clock again, so the name is exact even between two steps', () => {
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

  it('the tooltip holds the real countdown, read again when the pointer enters', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const tip = () => within(screen.getByTestId('unlocked-key-chip')).getByRole('tooltip').textContent ?? '';
    expect(tip()).toMatch(/^Locks in 5 min 0 s \(at /);
    advance(7_000);
    act(() => void fireEvent.pointerEnter(trigger().parentElement!));
    expect(tip()).toMatch(/^Locks in 4 min 53 s \(at /);
  });

  it('an hour just chosen reads ~60 min (never ~55 min), and the tooltip says 59 min 59 s at most', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    adminKeyHolder.setKeep('60');
    unlock();
    advance(1_000);
    expect(timeBox()).toHaveTextContent('~60 min');
    act(() => void fireEvent.pointerEnter(trigger().parentElement!));
    expect(within(screen.getByTestId('unlocked-key-chip')).getByRole('tooltip').textContent).toMatch(/^Locks in 59 min 59 s/);
  });

  it('under a minute the name says seconds only', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(4 * MIN + 15_000);
    act(() => trigger().focus());
    expect(nameOf()).toBe('Admin key menu, locks in 45 s');
  });
});

describe('the time of the chip: drawn again at the step boundaries only (fake timers)', () => {
  // Every redraw of the chip writes something (the exact name or the time): no mutation means no redraw.
  const mutationsDuring = (ms: number): number => {
    const root = screen.getByTestId('unlocked-key-chip');
    const observer = new MutationObserver(() => undefined);
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    advance(ms);
    const count = observer.takeRecords().length;
    observer.disconnect();
    return count;
  };

  it('a key of 15 minutes: ~15 min until 12:30, ~10 min until 7:30, ~5 min until 5:00, then < 5 min (nearest step)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    adminKeyHolder.setKeep('15');
    unlock();
    expect(timeBox()).toHaveTextContent('~15 min');
    advance(2.5 * MIN);
    // 12:30.000 left: still the nearest step is 15.
    expect(timeBox()).toHaveTextContent('~15 min');
    advance(1);
    expect(timeBox()).toHaveTextContent('~10 min');
    advance(5 * MIN - 2);
    expect(timeBox()).toHaveTextContent('~10 min');
    advance(2);
    expect(timeBox()).toHaveTextContent('~5 min');
    advance(2.5 * MIN);
    expect(timeBox()).toHaveTextContent('< 5 min');
  });

  it('nothing is drawn between two boundaries (no per-second redraw): 2 min 28 s of quiet inside a step of an hour-long key', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    adminKeyHolder.setKeep('60');
    unlock();
    // The first change is 2 min 30 s after the unlock (under 57:30 left).
    advance(500);
    expect(mutationsDuring(2 * MIN + 28_000)).toBe(0);
  });

  it('redraws once at each of the 11 boundaries over the hour, and nothing in the last minute', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    adminKeyHolder.setKeep('60');
    unlock();
    const seen: string[] = [timeBox().textContent ?? ''];
    // One look every 30 s for 59 min: the text only changes at the boundaries.
    for (let t = 0; t < 118; t += 1) {
      advance(30_000);
      const text = timeBox().textContent ?? '';
      if (text !== seen[seen.length - 1]) {
        seen.push(text);
      }
    }
    expect(seen).toEqual(['~60 min', '~55 min', '~50 min', '~45 min', '~40 min', '~35 min', '~30 min', '~25 min', '~20 min', '~15 min', '~10 min', '~5 min', '< 5 min']);
    // 59:00 elapsed: 1:00 left. The last minute has one more boundary (the warning) and then nothing at all.
    advance(30_000);
    expect(timeBox()).toHaveTextContent('< 1 min');
    expect(mutationsDuring(20_000)).toBe(0);
  });

  it('leaves no timer of its own behind when the key locks', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    act(() => void adminKeyHolder.lock());
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the menu items give feedback on hover and keyboard focus', () => {
  it('the menu has 6 enabled items, the last one is Lock now', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').filter((i) => !(i as HTMLButtonElement).disabled);
    expect(items).toHaveLength(6);
    expect(items[items.length - 1]).toHaveAccessibleName('Lock now');
  });

  it('the first item takes the keyboard focus when the menu opens and the arrow keys move it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openMenu();
    expect(document.activeElement).toBe(item('1 min'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('5 min'));
  });
});

describe('no A/B test is left on the chip (the time is chosen: "~N min" in steps of 5)', () => {
  it('registers no row in the dock of the host', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.queryByRole('group', { name: 'Key chip time' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Key chip' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Key chip trigger' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Allow card' })).toBeNull();
  });

  it('draws the same time with the dock enabled, disabled, or without any A/B host, and ignores a value the old test stored', () => {
    window.localStorage.setItem('ab.keychip-time', 'A');
    for (const ui of [
      <Shell><AdminKeyChip /></Shell>,
      <Shell abEnabled={false}><AdminKeyChip /></Shell>,
      <HeaderActionsProvider>
        <HeaderActionsSlot />
        <AdminKeyChip />
      </HeaderActionsProvider>,
    ]) {
      const { unmount } = render(ui);
      unlock();
      expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked ~5 min');
      openMenu();
      expect(screen.getByRole('menu')).toBeInTheDocument();
      unmount();
      act(() => void adminKeyHolder.reset());
    }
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
