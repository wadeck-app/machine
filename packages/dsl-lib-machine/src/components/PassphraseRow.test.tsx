import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { InlineAllowForm } from './InlineAllowForm.js';
import { PassphraseRow } from './PassphraseRow.js';

// The passphrase field and "Keep unlocked for" are ONE row of two cells. jsdom has no layout: the alignment, the tracks and the sizes are measured by
// `npm run check:layout` (real browser) and the look by dsl-ui.

const modalProps = { title: 'Allow?', details: [{ label: 'Machine', value: 'desktop' }], warning: 'careful', confirmLabel: 'Sign and allow', onConfirm: vi.fn(), onCancel: vi.fn() };

/** The grid row, and what is shared by every surface. */
function expectAlignedRow(row: HTMLElement) {
  const field = screen.getByLabelText('Admin passphrase');
  // dsl-ui FieldSecret draws the hidden read-only username twin the password manager pairs with the passphrase: one fixed login for the admin passphrase.
  const twin = document.querySelector('input[autocomplete="username"]');
  expect(twin).not.toBeNull();
  expect((twin as HTMLInputElement).value).toBe('machine-admin');
  expect((twin as HTMLInputElement).readOnly).toBe(true);
  expect(twin?.getAttribute('aria-hidden')).toBe('true');
  expect(twin?.getAttribute('tabindex')).toBe('-1');
  expect((twin as HTMLInputElement).compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const select = screen.getByLabelText('Keep unlocked for') as HTMLSelectElement;
  // Two direct cells of the row: the field block and the select block.
  expect(row.children).toHaveLength(2);
  const cell = row.children[1] as HTMLElement;
  expect(cell.contains(select)).toBe(true);
  expect(row.children[0]?.contains(field)).toBe(true);
  // The hint belongs to the left cell only.
  const left = row.children[0] as HTMLElement;
  expect(left.textContent).toContain('Hint: h9');
  expect(cell.textContent).not.toContain('Hint');
}

describe('PassphraseRow', () => {
  it('is one row of two cells: field left (hint under it), select right', () => {
    render(<PassphraseRow passphrase={{ current: null }} hint="h9" />);
    expectAlignedRow(screen.getByTestId('passphrase-row'));
  });

  it('showKeep=false: only the field, on the whole row', () => {
    render(<PassphraseRow passphrase={{ current: null }} hint="h9" showKeep={false} />);
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    expect(screen.getByLabelText('Admin passphrase')).toBeInTheDocument();
  });

  it('the inline Allow card with a fixed lifetime uses the shared row', () => {
    render(<InlineAllowForm label="Allow ls" onCancel={vi.fn()} onSubmit={vi.fn()} hint="h9" fixedChoice={{ kind: '1h', customKind: 'duration', customText: '' }} />);
    expectAlignedRow(screen.getByTestId('passphrase-row'));
  });

  it('the confirm modal uses the shared row', () => {
    render(<ConfirmSignModal {...modalProps} hint="h9" />);
    expectAlignedRow(screen.getByTestId('passphrase-row'));
  });
});
