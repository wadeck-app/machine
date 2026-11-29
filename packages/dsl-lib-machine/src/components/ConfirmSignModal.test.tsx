import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmSignModal } from './ConfirmSignModal.js';

// The passphrase hint (decision 57): stored in clear in the key file, shown BEFORE the passphrase is typed, never a secret.

const base = { title: 'Allow?', details: [{ label: 'Machine', value: 'desktop' }], warning: 'careful', confirmLabel: 'Sign and allow', onConfirm: vi.fn(), onCancel: vi.fn() };

describe('the passphrase hint of the signing dialog', () => {
  it('is the helpText of the passphrase field (the standard small text UNDER the field, in aria-describedby), shown before anything is typed, no custom box', () => {
    render(<ConfirmSignModal {...base} hint="the street of my first school" />);
    const field = screen.getByLabelText('Admin passphrase');
    // The helpText of the field (FieldSecret): described by it, after the input, before anything is typed.
    const helpId = field.getAttribute('aria-describedby');
    expect(helpId).not.toBeNull();
    const help = document.getElementById(helpId as string);
    expect(help).toHaveTextContent('Hint: the street of my first school');
    expect(field.compareDocumentPosition(help as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    expect(field).toHaveValue('');
  });

  it('shows no description at all when the key has no hint', () => {
    render(<ConfirmSignModal {...base} />);
    expect(screen.queryByText(/Hint:/)).toBeNull();

  });

  it('is not shown when no passphrase is asked (informational dialog)', () => {
    render(<ConfirmSignModal {...base} needsPassphrase={false} hint="should not appear" />);
    expect(screen.queryByText(/Hint:/)).toBeNull();
  });

  it('is text only: markup in a hint is shown as text, never interpreted', () => {
    render(<ConfirmSignModal {...base} hint="<b>bold</b>" />);
    expect(screen.getByText('Hint: <b>bold</b>')).toBeInTheDocument();
    expect(screen.getByText('Hint: <b>bold</b>').querySelector('b')).toBeNull();
  });
});

describe('the warning box of the signing dialog', () => {
  it('is shown when there is a warning, and no empty box when the dialog has none (the caller already said it)', () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    expect(screen.getByText('careful')).toBeInTheDocument();
    rerender(<ConfirmSignModal {...base} warning="" />);
    expect(screen.queryByText('careful')).toBeNull();
  });
});

describe('the held admin key in the signing dialog (decision 92)', () => {
  const key = () => {
    let locked = false;
    return { privateKey: {} as CryptoKey, publicKeyRaw: new Uint8Array(32), publicKey: 'p', keyId: 'k'.repeat(32), lock: () => { locked = true; }, isLocked: () => locked };
  };

  it('the confirm button is the primary one by default and the danger one when the action destroys something (UX review 6, 5)', () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    expect(screen.getByRole('button', { name: 'Sign and allow' }).className).toContain('color-primary-solid');
    rerender(<ConfirmSignModal {...base} confirmVariant="danger" />);
    const danger = screen.getByRole('button', { name: 'Sign and allow' });
    expect(danger.className).toMatch(/(^| )bg-danger( |$)/);
    expect(danger.className).not.toMatch(/color-primary-solid/);
  });

  it('locked: the passphrase field and "Keep unlocked for" (5 min by default) are shown, and take() gives the typed passphrase', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmSignModal {...base} onConfirm={onConfirm} />);
    expect((screen.getByLabelText('Keep unlocked for') as HTMLSelectElement).value).toBe('5');
    await userEvent.type(screen.getByLabelText('Admin passphrase'), 'secret words');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    const take = onConfirm.mock.calls[0]?.[0] as () => string | null;
    expect(take()).toBe('secret words');
  });

  it('unlocked: the summary of what is signed stays, there is NO passphrase field and no hint, the bar shows the countdown, and ONE click signs with take() = null', async () => {
    const onConfirm = vi.fn();
    adminKeyHolder.hold(key());
    render(<ConfirmSignModal {...base} hint="my hint" onConfirm={onConfirm} />);
    expect(screen.getByText('Machine')).toBeInTheDocument();
    expect(screen.getByText('desktop')).toBeInTheDocument();
    expect(screen.getByText('careful')).toBeInTheDocument();
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(screen.queryByTestId('passphrase-hint')).toBeNull();
    expect(screen.getByText(/Admin key unlocked, locks in 5:00/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect((onConfirm.mock.calls[0]?.[0] as () => string | null)()).toBeNull();
  });

  it('Cancel stays the default focus when unlocked: Enter without thinking never signs', async () => {
    adminKeyHolder.hold(key());
    render(<ConfirmSignModal {...base} />);
    // The Dialog moves the focus to what asks for it (autoFocus of the Cancel button) on the next animation frame.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
  });

  it('Lock now in the dialog brings the passphrase field back', async () => {
    adminKeyHolder.hold(key());
    render(<ConfirmSignModal {...base} />);
    await userEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(screen.queryByText(/Admin key unlocked/)).toBeNull();
  });

  it('a key that locks itself while the dialog is open brings the field back too (never a click that fails)', () => {
    vi.useFakeTimers();
    try {
      adminKeyHolder.hold(key());
      render(<ConfirmSignModal {...base} />);
      expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
      act(() => void vi.advanceTimersByTime(5 * 60_000));
      expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('askEveryTime: no unlock window (approve from the page)', () => {
  const key = () => {
    let locked = false;
    return { privateKey: {} as CryptoKey, publicKeyRaw: new Uint8Array(32), publicKey: 'p', keyId: 'k'.repeat(32), lock: () => { locked = true; }, isLocked: () => locked };
  };

  it('asks the passphrase even while a key is held in this page, and offers no "Keep unlocked for" and no unlocked bar', async () => {
    const onConfirm = vi.fn();
    adminKeyHolder.hold(key());
    render(<ConfirmSignModal {...base} askEveryTime onConfirm={onConfirm} />);
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    expect(screen.queryByText(/Admin key unlocked/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    // Nothing typed: nothing is confirmed, never a null passphrase.
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the admin passphrase');
  });

  it('take() returns the typed passphrase ONCE and empties the field', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmSignModal {...base} askEveryTime onConfirm={onConfirm} />);
    const field = screen.getByLabelText('Admin passphrase') as HTMLInputElement;
    await userEvent.type(field, 'secret words');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    const take = onConfirm.mock.calls[0]?.[0] as () => string | null;
    expect(field.value).toBe('secret words');
    expect(take()).toBe('secret words');
    expect(field.value).toBe('');
  });
});

describe('the busy state of the signing dialog (admin-ui.md, "Approve flow UX fixes")', () => {
  it('has no side column: the progress of an approval is the timeline of the page, never a second one in the dialog', () => {
    render(<ConfirmSignModal {...base} />);
    expect(screen.getByRole('dialog').querySelector('[data-part="aside"]')).toBeNull();
  });

  it('while busy the passphrase field is not shown, a short status line says what happens, and the buttons are off', () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    expect(screen.getByLabelText('Admin passphrase')).toBeVisible();
    rerender(<ConfirmSignModal {...base} busy />);
    expect(screen.getByLabelText('Admin passphrase')).not.toBeVisible();
    expect(screen.getByRole('status', { name: 'Signing...' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    rerender(<ConfirmSignModal {...base} busy busyLabel="Sending the documents..." />);
    expect(screen.getByRole('status', { name: 'Sending the documents...' })).toBeInTheDocument();
  });

  it('the confirm button keeps its own label while busy (same width, no long sentence in it)', () => {
    const { rerender } = render(<ConfirmSignModal {...base} busy busyLabel="Signing and telling the other machines..." />);
    expect(screen.getByRole('button', { name: 'Sign and allow' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Signing/ })).toBeNull();
    rerender(<ConfirmSignModal {...base} />);
    expect(screen.getByRole('button', { name: 'Sign and allow' })).toBeEnabled();
  });

  // Browser review (UX review 7): replacing the form by one line shrank the dialog and moved the footer buttons up by 85 px; the body keeps the height the form had.
  it('while busy the body keeps the height the form had, so the footer buttons do not jump', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 180 });
    try {
      const { rerender } = render(<ConfirmSignModal {...base} />);
      expect(screen.getByTestId('sign-body').style.minHeight).toBe('');
      rerender(<ConfirmSignModal {...base} busy />);
      expect(screen.getByTestId('sign-body').style.minHeight).toBe('180px');
      rerender(<ConfirmSignModal {...base} />);
      expect(screen.getByTestId('sign-body').style.minHeight).toBe('');
    } finally {
      if (original !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', original);
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>)['offsetHeight'];
      }
    }
  });

  it('the passphrase field is in the form from the first render and ONE click on the confirm button signs: no intermediate step', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmSignModal {...base} onConfirm={onConfirm} />);
    await userEvent.type(screen.getByLabelText('Admin passphrase'), 'secret words');
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect((onConfirm.mock.calls[0]?.[0] as () => string | null)()).toBe('secret words');
  });

  it('while busy the field and the children stay MOUNTED, only hidden (the caller took the passphrase already and the focus effect refocuses the field after an error)', () => {
    const { rerender } = render(<ConfirmSignModal {...base}><p>extra control</p></ConfirmSignModal>);
    rerender(<ConfirmSignModal {...base} busy><p>extra control</p></ConfirmSignModal>);
    const field = screen.getByLabelText('Admin passphrase');
    expect(field.closest('[hidden]')).not.toBeNull();
    expect(screen.getByText('extra control').closest('[hidden]')).not.toBeNull();
    expect(screen.getByText('extra control')).not.toBeVisible();
    // Exactly ONE status line, with the spinner: no second sentence anywhere.
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('confirmDisabled switches the confirm button off (a value that cannot be signed), the form stays', () => {
    render(<ConfirmSignModal {...base} confirmDisabled />);
    expect(screen.getByRole('button', { name: 'Sign and allow' })).toBeDisabled();
    expect(screen.getByLabelText('Admin passphrase')).toBeVisible();
  });

  it('cancelLabel renames the secondary button (a form that only closes, like the aliases, says Close); it defaults to Cancel', () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    rerender(<ConfirmSignModal {...base} cancelLabel="Close" />);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('the standard dialog of the design system hosts the signing form', () => {
  it('is the Dialog of dsl-ui: a modal named by its title, with the standard "Close dialog" cross, and the passphrase form and its footer buttons inside it', () => {
    render(<ConfirmSignModal {...base} />);
    const dialog = screen.getByRole('dialog', { name: 'Allow?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('dialog-backdrop')).toContainElement(dialog);
    expect(dialog).toContainElement(screen.getByRole('button', { name: 'Close dialog' }));
    expect(dialog).toContainElement(screen.getByLabelText('Admin passphrase'));
    expect(dialog).toContainElement(screen.getByRole('button', { name: 'Sign and allow' }));
  });

  it('Escape and the cross ask to cancel, but not while the signature is made', async () => {
    const onCancel = vi.fn();
    const { rerender } = render(<ConfirmSignModal {...base} onCancel={onCancel} />);
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    rerender(<ConfirmSignModal {...base} onCancel={onCancel} busy />);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('Cancel is the default focus, also with a passphrase field: Enter without thinking never signs', async () => {
    render(<ConfirmSignModal {...base} />);
    // The Dialog moves the focus to what asks for it (autoFocus of the Cancel button) on the next animation frame.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
  });

  // The buttons sit in the footer bar of the Dialog (themed divider), outside the form: the HTML `form` attribute ties the submit button to it, which is what makes Enter in the
  // passphrase field sign in a browser (jsdom's implicit submission ignores a button outside the form: Enter was checked in the real browser, see admin-ui.md UX review 7).
  it('the submit button of the footer bar belongs to the form of the passphrase field, and a click on it confirms', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmSignModal {...base} onConfirm={onConfirm} />);
    const submit = screen.getByRole('button', { name: base.confirmLabel });
    const field = screen.getByLabelText('Admin passphrase');
    expect(submit).toHaveAttribute('type', 'submit');
    expect((submit as HTMLButtonElement).form).not.toBeNull();
    expect((submit as HTMLButtonElement).form).toBe(field.closest('form'));
    await userEvent.type(field, 'secret words');
    await userEvent.click(submit);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('the footer divider is the one of the Dialog bar (a themed border colour), not a bare border-t', () => {
    render(<ConfirmSignModal {...base} />);
    const bar = screen.getByRole('button', { name: 'Cancel' }).parentElement as HTMLElement;
    expect(bar.className).toContain('border-border');
  });
});

describe('a wrong passphrase and the focus (UX review)', () => {
  const WRONG = 'admin key file: wrong passphrase or damaged key file';

  it('a wrong passphrase says what to do first, and keeps the message of the core as the detail', () => {
    render(<ConfirmSignModal {...base} error={WRONG} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Nothing was signed. Retype the passphrase.');
    expect(alert).toHaveTextContent(WRONG);
    expect((alert.textContent ?? '').indexOf('Nothing was signed')).toBeLessThan((alert.textContent ?? '').indexOf('admin key file'));
  });

  it('any other error is shown as it is', () => {
    render(<ConfirmSignModal {...base} error="the relay answered 503" />);
    expect(screen.getByRole('alert')).toHaveTextContent('the relay answered 503');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Retype the passphrase');
  });

  it('the focus returns to the passphrase field when an error appears (the person retypes at once)', async () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    expect(screen.getByLabelText('Admin passphrase')).not.toHaveFocus();
    rerender(<ConfirmSignModal {...base} error={WRONG} />);
    await waitFor(() => expect(screen.getByLabelText('Admin passphrase')).toHaveFocus());
  });

  it('an empty passphrase also puts the focus back in the field', async () => {
    render(<ConfirmSignModal {...base} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the admin passphrase to sign. Nothing was signed.');
    expect(screen.getByLabelText('Admin passphrase')).toHaveFocus();
  });

  it('when the dialog becomes informational (the result view) the focus moves to Close, never to the page body', async () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    // The person pressed the confirm button: the focus is on it, and it is gone in the result view.
    screen.getByRole('button', { name: 'Sign and allow' }).focus();
    rerender(<ConfirmSignModal {...base} title="laptop approved" needsPassphrase={false} />);
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });
});

describe('the place of the alert (UX review 4, g)', () => {
  it('the space of the alert is reserved before any error: the same element holds the alert when it appears, so the buttons do not move', () => {
    const { rerender } = render(<ConfirmSignModal {...base} />);
    const slot = screen.getByTestId('alert-slot');
    expect(slot.className).toMatch(/min-h-/);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<ConfirmSignModal {...base} error="wrong passphrase or damaged key file (detail)" />);
    expect(screen.getByTestId('alert-slot')).toBe(slot);
    expect(slot).toContainElement(screen.getByRole('alert'));
  });

  it('an informational dialog (no passphrase) reserves nothing: its message is not an alert about a field', () => {
    render(<ConfirmSignModal {...base} needsPassphrase={false} />);
    expect(screen.queryByTestId('alert-slot')).toBeNull();
  });
});
