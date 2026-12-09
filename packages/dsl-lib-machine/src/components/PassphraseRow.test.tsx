import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { InlineAllowForm } from './InlineAllowForm.js';
import { PassphraseRow } from './PassphraseRow.js';

// The passphrase field and "Keep unlocked for" are ALIGNED by structure (user feedback 2026-12-06: labels, tops and heights drifted). jsdom has no layout: the measures
// themselves are in `npm run check:layout` (real browser). Here: ONE grid row, `items-start`, both standard fields of the same default size, no wrapper around the select.

const modalProps = { title: 'Allow?', details: [{ label: 'Machine', value: 'desktop' }], warning: 'careful', confirmLabel: 'Sign and allow', onConfirm: vi.fn(), onCancel: vi.fn() };

/** The grid row, and what is shared by every surface. */
function expectAlignedRow(row: HTMLElement) {
  expect(row.className).toContain('grid');
  expect(row.className).toContain('items-start');
  // The two tracks: the field takes the free space (at least 12 rem), the select is exactly 10 rem.
  expect(row.style.gridTemplateColumns).toBe('minmax(12rem, 1fr) minmax(10rem, 10rem)');
  // Never the old `items-end` (a hint under the left field pushed the right label down) nor a flex row that wraps.
  expect(row.className).not.toContain('items-end');
  expect(row.className).not.toContain('flex');
  const field = screen.getByLabelText('Admin passphrase');
  const select = screen.getByLabelText('Keep unlocked for') as HTMLSelectElement;
  // Same default size on both: the select has no `sm` classes, the input has the same vertical padding and text size.
  expect(select.className).toContain('py-2');
  expect(select.className).toContain('text-sm');
  expect(field.className).toContain('py-2');
  expect(field.className).toContain('text-sm');
  // Two direct cells of the row: the field block and the select block, with no wrapper (width, padding, border) around the select field.
  expect(row.children).toHaveLength(2);
  const cell = row.children[1] as HTMLElement;
  expect(cell.contains(select)).toBe(true);
  expect(cell.className).not.toMatch(/\b(p|px|py|pt|pb|border|w-\d+|mt)-?/);
  expect(row.children[0]?.contains(field)).toBe(true);
  // The hint belongs to the left cell only.
  const left = row.children[0] as HTMLElement;
  expect(left.textContent).toContain('Hint: h9');
  expect(cell.textContent).not.toContain('Hint');
}

describe('PassphraseRow', () => {
  it('is one grid row with items-start: field left (hint under it), select right, no wrapper', () => {
    render(<PassphraseRow passphrase={{ current: null }} hint="h9" />);
    expectAlignedRow(screen.getByTestId('passphrase-row'));
  });

  it('showKeep=false: only the field, on the whole row', () => {
    render(<PassphraseRow passphrase={{ current: null }} hint="h9" showKeep={false} />);
    expect(screen.queryByLabelText('Keep unlocked for')).toBeNull();
    expect(screen.getByTestId('passphrase-row').style.gridTemplateColumns).toBe('minmax(0rem, 1fr)');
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
