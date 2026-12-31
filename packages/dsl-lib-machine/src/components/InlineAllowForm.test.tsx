import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { wakingStore } from '../lib/wakingStore.js';
import { InlineAllowForm } from './InlineAllowForm.js';

// The inline Allow form and the held admin key (decision 92).

const props = { label: 'Allow ls', consequence: () => 'Every trusted peer may then run this', onCancel: vi.fn() };
const key = () => {
  let locked = false;
  return { privateKey: {} as CryptoKey, publicKeyRaw: new Uint8Array(32), publicKey: 'p', keyId: 'k'.repeat(32), lock: () => { locked = true; }, isLocked: () => locked };
};

describe('InlineAllowForm', () => {
  it('locked: asks the passphrase; "Keep unlocked for" is in the folded Details', async () => {
    const onSubmit = vi.fn();
    render(<InlineAllowForm {...props} hint="a hint" onSubmit={onSubmit} />);
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect((screen.getByLabelText('Keep unlocked for') as HTMLSelectElement).value).toBe('5');
    const helpId = screen.getByLabelText('Admin passphrase').getAttribute('aria-describedby');
    expect(document.getElementById(helpId ?? 'none')).toHaveTextContent('Hint: a hint');
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    await userEvent.type(screen.getByLabelText('Admin passphrase'), 'abc def');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect((onSubmit.mock.calls[0]?.[1] as () => string | null)()).toBe('abc def');
  });

  it('unlocked: no passphrase field and no hint, the lifetime and the consequence sentence stay, ONE click signs with take() = null', async () => {
    const onSubmit = vi.fn();
    adminKeyHolder.hold(key());
    render(<InlineAllowForm {...props} hint="a hint" onSubmit={onSubmit} />);
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    // One plain sentence: no coloured notice, no status role.
    expect(screen.getByText('Every trusted peer may then run this')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    expect(screen.getByTestId('lifetime-picker')).toBeInTheDocument();
    // The chip of the page header says it once: the form does not repeat it.
    expect(screen.queryByText(/unlocked/i)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect((onSubmit.mock.calls[0]?.[1] as () => string | null)()).toBeNull();
  });

  it('with a FIXED lifetime (the select of the card): no picker and no consequence sentence, the form is only the key; submit passes that lifetime', async () => {
    const onSubmit = vi.fn();
    render(<InlineAllowForm {...props} hint="a hint" fixedChoice={{ kind: '1h', customKind: 'duration', customText: '' }} onSubmit={onSubmit} />);
    expect(screen.queryByTestId('lifetime-picker')).toBeNull();
    // The only select of the card form is the key: it stays beside the passphrase, no fold.
    expect(screen.getByLabelText('Keep unlocked for')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    expect(screen.queryByText('Every trusted peer may then run this')).toBeNull();
    await userEvent.type(screen.getByLabelText('Admin passphrase'), 'abc def{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ ok: true, flags: { for: '1h' } });
  });

  it('an empty passphrase is still refused when locked', async () => {
    const onSubmit = vi.fn();
    render(<InlineAllowForm {...props} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter the admin passphrase/);
  });
});

// MACH-174 D2: the target could not be read; the alternative is a second button, only when the caller says it can work.
describe('InlineAllowForm: the alternative way to sign (the copy held here, without reading the target)', () => {
  it('without it there is ONE submit and it says Sign and allow', () => {
    render(<InlineAllowForm {...props} onSubmit={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: /allow|copy/i }).map((b) => b.textContent)).toEqual(['Sign and allow']);
  });

  it('with it: the main button reads again, the alternative button says what it skips, and each reports its own way', async () => {
    const onSubmit = vi.fn();
    render(<InlineAllowForm {...props} onSubmit={onSubmit} alternative={{ label: 'Sign on the last verified copy without reading laptop' }} />);
    expect(screen.queryByRole('button', { name: 'Sign and allow' })).toBeNull();
    await userEvent.type(screen.getByLabelText('Admin passphrase'), 'abc def');
    await userEvent.click(screen.getByRole('button', { name: 'Sign on the last verified copy without reading laptop' }));
    expect(onSubmit.mock.calls[0]?.[2]).toBe('copy');
    await userEvent.click(screen.getByRole('button', { name: 'Read again and allow' }));
    expect(onSubmit.mock.calls[1]?.[2]).toBe('read');
  });
});

// MACH-216 (T9): while the signature is made the form says so in words (the unlock of the key takes seconds), not only a spinner on the button.
describe('InlineAllowForm: progress while signing', () => {
  it('busy: a status line says the page is signing, and the buttons are off', () => {
    render(<InlineAllowForm {...props} busy hint="a hint" onSubmit={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Signing: unlocking the key can take a few seconds.');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('not busy: no status line', () => {
    render(<InlineAllowForm {...props} hint="a hint" onSubmit={vi.fn()} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('MACH-260: while the page wakes the machine, the status line says so', () => {
    const done = wakingStore.begin('laptop');
    const view = render(<InlineAllowForm {...props} busy onSubmit={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Waking laptop...');
    view.unmount();
    done();
  });
});
