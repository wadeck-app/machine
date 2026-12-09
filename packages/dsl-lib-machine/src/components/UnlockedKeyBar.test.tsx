import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';
import { HeaderActionsHost } from '../testHeaderActions.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';

// The badge of the held admin key and the "Keep unlocked for" choice (decision 92).

function fakeKey(): UnlockedAdminKey & { lockCalls: number } {
  let locked = false;
  const key = {
    privateKey: {} as CryptoKey,
    publicKeyRaw: new Uint8Array(32),
    publicKey: 'pub',
    keyId: 'k'.repeat(32),
    lockCalls: 0,
    lock() {
      locked = true;
      key.lockCalls++;
    },
    isLocked: () => locked,
  };
  return key;
}

const MIN = 60_000;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('UnlockedKeyBar', () => {
  it('shows nothing while the key is locked', () => {
    const { container } = render(<UnlockedKeyBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says the key is unlocked and counts down to the lock, every second', () => {
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(fakeKey()));
    expect(screen.getByText('Admin key unlocked, locks in 5:00')).toBeInTheDocument();
    advance(28_000);
    expect(screen.getByText('Admin key unlocked, locks in 4:32')).toBeInTheDocument();
  });

  it('a signature (touch) puts the countdown back to the full duration', () => {
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(fakeKey()));
    advance(2 * MIN);
    expect(screen.getByText('Admin key unlocked, locks in 3:00')).toBeInTheDocument();
    act(() => adminKeyHolder.touch());
    expect(screen.getByText('Admin key unlocked, locks in 5:00')).toBeInTheDocument();
  });

  it('disappears by itself when the idle time runs out, and the key is locked', () => {
    const key = fakeKey();
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(key));
    advance(5 * MIN);
    expect(screen.queryByText(/Admin key unlocked/)).toBeNull();
    expect(key.lockCalls).toBe(1);
  });

  it('Lock now wipes and locks the key at once', () => {
    const key = fakeKey();
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(key));
    fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    expect(adminKeyHolder.current()).toBeNull();
    expect(key.lockCalls).toBe(1);
    expect(screen.queryByText(/Admin key unlocked/)).toBeNull();
  });

  it('unmounting is NOT a reason to lock: the key survives a navigation inside the SPA and the next mount shows it', () => {
    const key = fakeKey();
    const first = render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(key));
    advance(60_000);
    first.unmount();
    expect(adminKeyHolder.current()).toBe(key);
    expect(key.lockCalls).toBe(0);
    render(<UnlockedKeyBar />);
    expect(screen.getByText('Admin key unlocked, locks in 4:00')).toBeInTheDocument();
  });
});

describe('KeepUnlockedSelect', () => {
  it('offers 1, 5, 15, 30, 60 minutes and ask every time, with 5 minutes selected by default', () => {
    render(<KeepUnlockedSelect />);
    const select = screen.getByLabelText('Keep unlocked for') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['1 min', '5 min', '15 min', '30 min', '1 h', 'Ask every time']);
    expect(select.value).toBe('5');
  });

  it('the choice is what the holder uses for the next unlock', () => {
    render(<KeepUnlockedSelect />);
    fireEvent.change(screen.getByLabelText('Keep unlocked for'), { target: { value: '15' } });
    expect(adminKeyHolder.keepChoice()).toBe('15');
    act(() => void adminKeyHolder.hold(fakeKey()));
    expect(adminKeyHolder.snapshot().expiresAt).toBe(Date.now() + 15 * MIN);
  });

  it('"Ask every time" leaves a key that is held now unlocked until its own expiry and applies from the next unlock', () => {
    const key = fakeKey();
    render(<KeepUnlockedSelect />);
    act(() => void adminKeyHolder.hold(key));
    fireEvent.change(screen.getByLabelText('Keep unlocked for'), { target: { value: 'ask' } });
    expect(adminKeyHolder.current()).toBe(key);
    expect(key.lockCalls).toBe(0);
    expect(adminKeyHolder.hold(fakeKey())).toBe(false);
  });
});

describe('UnlockedKeyBar as a pill in the header actions of the page (the Requests page)', () => {
  // The choice of the duration moved into a popup with a Save (UnlockedKeyChip.test.tsx): a select on the badge applied each change at once and nobody knew what it did.

  it('is nothing while the key is locked', () => {
    render(<UnlockedKeyBar variant="chip" />, { wrapper: HeaderActionsHost });
    expect(screen.getByTestId('header-actions-slot')).toBeEmptyDOMElement();
  });

  it('shows "Unlocked ~5 min" in steps of 5 minutes, with a menu button whose Lock now locks the key', () => {
    render(<UnlockedKeyBar variant="chip" />, { wrapper: HeaderActionsHost });
    act(() => void adminKeyHolder.hold(fakeKey()));
    const pill = screen.getByTestId('unlocked-key-chip');
    expect(pill).toHaveTextContent('Unlocked ~5 min');
    advance(28_000);
    expect(pill).toHaveTextContent('Unlocked < 5 min');
    expect(screen.queryByTestId('unlocked-key-bar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Admin key menu/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lock now' }));
    expect(adminKeyHolder.current()).toBeNull();
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
  });

  it('is drawn in the slot of the host (the header actions), not where it is written, and with no custom positioning', () => {
    render(
      <section data-testid="page">
        <UnlockedKeyBar variant="chip" />
      </section>,
      { wrapper: HeaderActionsHost },
    );
    act(() => void adminKeyHolder.hold(fakeKey()));
    const pill = screen.getByTestId('unlocked-key-chip');
    expect(screen.getByTestId('header-actions-slot')).toContainElement(pill);
    expect(screen.getByTestId('page')).not.toContainElement(pill);
    // Flex utilities only: pushed to the end of the row of the shell, never shrunk.
    expect(pill.className).toBe('ml-auto shrink-0');
    expect(pill.className).not.toMatch(/absolute|fixed|left-|right-|top-/);
    expect(pill.getAttribute('style')).toBeNull();
  });

  it('without a host (no provider, no slot) it shows nothing and does not throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { container } = render(<UnlockedKeyBar variant="chip" />);
      expect(() => act(() => void adminKeyHolder.hold(fakeKey()))).not.toThrow();
      expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
      expect(container).toBeEmptyDOMElement();
    } finally {
      warn.mockRestore();
    }
  });

  it('the countdown is not announced (no live region for it); the lock itself is announced once', () => {
    render(<UnlockedKeyBar variant="chip" />, { wrapper: HeaderActionsHost });
    act(() => void adminKeyHolder.hold(fakeKey()));
    // The only live region of the chip is the empty polite one for the confirmation of a choice (UnlockedKeyChip.test.tsx).
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByTestId('unlocked-key-chip')).toHaveTextContent('Unlocked ~5 min');
    const tip = 'The admin key stays in this page only; it locks when the time runs out, on Lock, or on reload';
    expect(within(screen.getByTestId('unlocked-key-chip')).getByRole('tooltip').textContent).toMatch(/^Locks in 5 min 0 s \(at \d{1,2}:\d{2}:\d{2}[^)]*\)\. /);
    expect(within(screen.getByTestId('unlocked-key-chip')).getByRole('tooltip').textContent).toContain(tip);
    advance(5 * MIN);
    expect(screen.queryByTestId('unlocked-key-chip')).toBeNull();
    const announced = screen.getByRole('status');
    expect(announced).toHaveAttribute('aria-live', 'polite');
    expect(announced).toHaveTextContent('Admin key locked');
  });

  it('is in the ok state, and in the warning state (warning triangle) when less than 60 seconds remain', () => {
    render(<UnlockedKeyBar variant="chip" />, { wrapper: HeaderActionsHost });
    act(() => void adminKeyHolder.hold(fakeKey()));
    advance(4 * MIN);
    const chip = screen.getByTestId('unlocked-key-chip');
    expect(chip).toHaveTextContent('Unlocked < 5 min');
    expect(chip.querySelector('[data-key-state="ok"]')).not.toBeNull();
    advance(1_000);
    expect(chip).toHaveTextContent('Unlocked < 1 min');
    expect(chip.querySelector('[data-key-state="warning"]')).not.toBeNull();
    expect(chip.querySelector('[data-key-state="ok"]')).toBeNull();
  });
});

describe('one indicator per page', () => {
  it('a dialog bar next to the page pill says no passphrase is needed, without a second countdown or Lock', () => {
    render(
      <>
        <UnlockedKeyBar variant="chip" />
        <UnlockedKeyBar />
      </>,
      { wrapper: HeaderActionsHost },
    );
    act(() => void adminKeyHolder.hold(fakeKey()));
    expect(screen.getAllByTestId('key-time')).toHaveLength(1);
    // The chip is one menu button: no Lock button of the dialog bar, no Lock icon.
    expect(screen.queryAllByRole('button', { name: /^lock/i })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: /^Admin key menu/ })).toHaveLength(1);
    expect(screen.queryByTestId('unlocked-key-bar')).toBeNull();
    expect(screen.getByText('No passphrase needed: the admin key is unlocked in this page.')).toBeInTheDocument();
  });

  it('without a pill the bar keeps its countdown and Lock now', () => {
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(fakeKey()));
    expect(screen.getByTestId('unlocked-key-bar')).toHaveTextContent('Admin key unlocked, locks in 5:00');
    expect(screen.getByRole('button', { name: 'Lock now' })).toBeInTheDocument();
  });

  it('when the pill goes away the bar is the indicator again', () => {
    const pill = render(<UnlockedKeyBar variant="chip" />, { wrapper: HeaderActionsHost });
    render(<UnlockedKeyBar />);
    act(() => void adminKeyHolder.hold(fakeKey()));
    expect(screen.queryByTestId('unlocked-key-bar')).toBeNull();
    pill.unmount();
    expect(screen.getByTestId('unlocked-key-bar')).toBeInTheDocument();
  });
});
