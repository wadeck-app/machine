import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { AbExperiments, HeaderActionsProvider, HeaderActionsSlot, PageHeader } from '@wadeck-app/dsl-ui';
import type { UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder, formatClock } from '../lib/adminKeyHolder.js';
import { AdminKeyChip } from './AdminKeyChip.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';

// The admin key chip in the breadcrumb row of the shell: next to the page name (never instead of it), at the right end, five variants of the
// "keep unlocked for" choice (A/B test "keychip", dev only): a choice applies at once.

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

const chooseVariant = (v: string) => window.localStorage.setItem('ab.keychip', v);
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

// The five proposals of the popup (A/B test "keychip", dev only). All of them: the same trigger, a choice applies at once (no Save, no Cancel), Escape closes
// and gives the focus back, a polite live region says what was applied, "Ask every time" says before the click that it locks now.
type Variant = 'A' | 'B' | 'C' | 'D' | 'E';
const VARIANTS: Variant[] = ['A', 'B', 'C', 'D', 'E'];
const TRIGGER = 'Change how long the key stays unlocked';
const ASK = 'Ask every time (locks now)';

const openPopup = () => fireEvent.click(screen.getByRole('button', { name: TRIGGER }));
const popup = () => screen.getByRole(screen.queryByRole('menu') ? 'menu' : 'dialog');
const openCollapsible = () => {
  const toggle = screen.queryByRole('button', { name: 'Auto-lock settings' });
  if (toggle && toggle.getAttribute('aria-expanded') === 'false') {
    fireEvent.click(toggle);
  }
};
const live = () => screen.getAllByRole('status').map((s) => s.textContent);

// How each variant chooses a duration (`1`, `5`, `15`, `30`, `60`, `ask`), starting from the held 5 min.
const LABELS: Record<string, string> = { '1': '1 min', '5': '5 min', '15': '15 min', '30': '30 min', '60': '1 h' };
const STEPS = ['1', '5', '15', '30', '60'];
function choose(v: Variant, value: string) {
  if (v === 'A') {
    fireEvent.click(screen.getByRole('menuitem', { name: value === 'ask' ? ASK : LABELS[value]! }));
  } else if (v === 'B') {
    fireEvent.click(within(popup()).getByRole('button', { name: value === 'ask' ? ASK : LABELS[value]! }));
  } else if (v === 'C' || v === 'D') {
    if (v === 'D') {
      openCollapsible();
    }
    fireEvent.change(within(popup()).getByLabelText('Auto-lock after'), { target: { value } });
  } else if (value === 'ask') {
    fireEvent.click(within(popup()).getByRole('switch'));
  } else {
    const thumb = within(popup()).getByRole('slider');
    const steps = STEPS.indexOf(value) - STEPS.indexOf('5');
    for (let i = 0; i < Math.abs(steps); i++) {
      fireEvent.keyDown(thumb, { key: steps > 0 ? 'ArrowRight' : 'ArrowLeft' });
    }
  }
}
function lockNow(v: Variant) {
  fireEvent.click(v === 'A' ? screen.getByRole('menuitem', { name: 'Lock now' }) : within(popup()).getByRole('button', { name: 'Lock now' }));
}

describe.each(VARIANTS)('variant %s: what the five proposals share', (v) => {
  beforeEach(() => chooseVariant(v));

  it('opens from the chevron next to the badge (the same trigger everywhere) and has no Save or Cancel', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 5:00');
    expect(screen.getByRole('button', { name: TRIGGER })).toHaveAttribute('aria-expanded', 'false');
    openPopup();
    expect(screen.getByRole('button', { name: TRIGGER })).toHaveAttribute('aria-expanded', 'true');
    expect(popup()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('a choice applies at once through the holder and the chip follows, with a polite live confirmation', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    choose(v, '15');
    expect(adminKeyHolder.keepChoice()).toBe('15');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Key unlocked 15:00');
    expect(live()).toContain('Locks 15 min after your last signature.');
    expect(screen.getAllByRole('status').find((s) => s.textContent === 'Locks 15 min after your last signature.')).toHaveAttribute('aria-live', 'polite');
  });

  it('"Ask every time" says before the click that it locks the key now, and locks it', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    if (v === 'D') {
      openCollapsible();
    }
    const told = v === 'E' ? /Turning it off locks the key now/ : v === 'B' ? /Every time locks now/ : /locks now/;
    expect(within(popup()).queryAllByText(told).length + within(popup()).queryAllByRole(v === 'A' ? 'menuitem' : 'option', { name: told }).length).toBeGreaterThan(0);
    choose(v, 'ask');
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
  });

  it('Lock now is one click, and so is the Lock icon', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    lockNow(v);
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    unlock();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(adminKeyHolder.current()).toBeNull();
  });

  it('Escape closes the popup, changes nothing, and the focus returns to the trigger', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const trigger = screen.getByRole('button', { name: TRIGGER });
    trigger.focus();
    fireEvent.click(trigger);
    expect(popup()).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(adminKeyHolder.keepChoice()).toBe('5');
    advance(50);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: TRIGGER }));
  });

  it('is at most w-72 wide', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    const panel = (screen.queryByTestId('context-menu-content') ?? screen.getByRole('dialog')) as HTMLElement;
    expect(panel.className).toMatch(/w-72|min-w-\[10rem\]/);
  });
});

describe('variant A: quick menu', () => {
  beforeEach(() => chooseVariant('A'));

  it('lists "Unlocked until", Extend, the durations with a check on the current one, Ask every time, then Lock now in danger tone', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([`Unlocked until ${clockIn(5 * MIN)}`, 'Extend by 5 min', '1 min', '5 min', '15 min', '30 min', '1 h', ASK, 'Lock now']);
    expect(items[0]).toBeDisabled();
    expect(items[8]).toHaveAttribute('data-danger', 'true');
    expect(items[3]!.querySelector('svg')).not.toHaveClass('invisible');
    expect(items[4]!.querySelector('svg')).toHaveClass('invisible');
  });

  it('Extend by 5 min pushes the lock time once, closes the menu and says so', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Extend by 5 min' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(adminKeyHolder.snapshot().expiresAt).toBe(Date.now() + 10 * MIN);
    expect(adminKeyHolder.keepChoice()).toBe('5');
    expect(live().join('|')).toContain(`Extended by 5 min: locks at ${clockIn(10 * MIN)} unless you sign.`);
  });

  it('a choice closes the menu', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    choose('A', '30');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('variant B: segmented control and countdown', () => {
  beforeEach(() => chooseVariant('B'));

  it('shows the time left, one pressed toggle per choice and one muted line', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    advance(60_000);
    openPopup();
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    expect(within(dialog).getByRole('progressbar')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('4:00');
    const toggles = within(dialog).getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'));
    expect(toggles.map((b) => b.textContent)).toEqual(['1m', '5m', '15m', '30m', '1h', 'Every time']);
    expect(toggles.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false', 'false', 'false']);
    expect(within(dialog).getByText(`Locks at ${clockIn(4 * MIN)} unless you sign. Every time locks now.`)).toBeInTheDocument();
  });

  it('the muted line follows a choice at once', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    choose('B', '60');
    expect(within(screen.getByRole('dialog')).getByText(`Locks at ${clockIn(60 * MIN)} unless you sign. Every time locks now.`)).toBeInTheDocument();
  });
});

describe('variant C: one select', () => {
  beforeEach(() => chooseVariant('C'));

  it('has a label "Auto-lock after", one select applied on change and the sentence of the choice', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    const select = within(dialog).getByLabelText('Auto-lock after') as HTMLSelectElement;
    expect(select.value).toBe('5');
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['1 min', '5 min', '15 min', '30 min', '1 h', ASK]);
    expect(within(dialog).getByText('Locks 5 min after your last signature.')).toBeInTheDocument();
    fireEvent.change(select, { target: { value: '60' } });
    expect(within(dialog).getByText('Locks 1 h after your last signature.')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('combobox')).toHaveLength(1);
  });
});

describe('variant D: sudo mode card', () => {
  beforeEach(() => chooseVariant('D'));

  it('shows the success notice, Extend, and the settings folded', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    expect(within(dialog).getByText(`Unlocked until ${clockIn(5 * MIN)}`)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Extend by 5 min' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Auto-lock settings' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).queryByLabelText('Auto-lock after')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Auto-lock settings' }));
    expect(within(dialog).getByLabelText('Auto-lock after')).toBeInTheDocument();
  });

  it('Extend by 5 min pushes the lock time once and the notice follows', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Extend by 5 min' }));
    expect(adminKeyHolder.snapshot().expiresAt).toBe(Date.now() + 10 * MIN);
    expect(within(screen.getByRole('dialog')).getByText(`Unlocked until ${clockIn(10 * MIN)}`)).toBeInTheDocument();
  });
});

describe('variant E: switch and steps', () => {
  beforeEach(() => chooseVariant('E'));

  it('has the switch on, the stepped slider with its value, and says what turning off does', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    const dialog = screen.getByRole('dialog', { name: 'Keep the key unlocked' });
    expect(within(dialog).getByRole('switch', { name: 'Keep the key unlocked between signatures' })).toBeChecked();
    const slider = within(dialog).getByRole('slider');
    expect(slider).toHaveAttribute('aria-valuemin', '0');
    expect(slider).toHaveAttribute('aria-valuemax', '4');
    expect(slider).toHaveAttribute('aria-valuenow', '1');
    expect(within(dialog).getByText('Locks 5 min after your last signature.')).toBeInTheDocument();
    expect(within(dialog).getByText('Turning it off locks the key now and asks the passphrase for every signature.')).toBeInTheDocument();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(adminKeyHolder.keepChoice()).toBe('15');
    expect(within(dialog).getByText('Locks 15 min after your last signature.')).toBeInTheDocument();
  });
});

describe('the A/B test is the dev dock of the host, never active elsewhere', () => {
  it('registers one row "Key chip" in the dock of the host, with the five variants', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    const row = screen.getByRole('group', { name: 'Key chip' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent?.charAt(0))).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(within(row).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('switching in the dock changes the popup and is kept (localStorage ab.keychip)', () => {
    render(<Shell><AdminKeyChip /></Shell>);
    unlock();
    fireEvent.click(within(screen.getByRole('group', { name: 'Key chip' })).getAllByRole('button')[4]!);
    expect(window.localStorage.getItem('ab.keychip')).toBe('E');
    openPopup();
    expect(within(screen.getByRole('dialog')).getByRole('switch')).toBeInTheDocument();
  });

  it('where the host did not enable experiments a stored choice is ignored: the reference variant (A), no dock', () => {
    chooseVariant('E');
    render(<Shell abEnabled={false}><AdminKeyChip /></Shell>);
    unlock();
    openPopup();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByTestId('ab-dock')).toBeNull();
  });

  it('without any A/B host (a test, a plain app) the chip is the reference variant and does not throw', () => {
    chooseVariant('E');
    render(
      <HeaderActionsProvider>
        <HeaderActionsSlot />
        <AdminKeyChip />
      </HeaderActionsProvider>,
    );
    unlock();
    openPopup();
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
