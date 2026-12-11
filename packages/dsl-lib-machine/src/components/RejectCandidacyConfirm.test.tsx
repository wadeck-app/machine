import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RejectCandidacyConfirm } from './RejectCandidacyConfirm.js';

// The rejection confirmation, INLINE on the page (no dialog over the timeline): a named region that NAMES the machine, with Cancel and the danger Reject.

describe('RejectCandidacyConfirm', () => {
  it('is a region of the page (never a dialog) that names the machine, offers Cancel and the danger Reject, and the sentence has room under it', () => {
    render(<RejectCandidacyConfirm name="thinkcentre" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: 'Reject thinkcentre?' })).toHaveTextContent('Reject thinkcentre?');
    expect(screen.getByText(/is refused and must post a new candidacy/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });

  it('Reject is the danger button (it refuses a machine), Cancel is not', () => {
    render(<RejectCandidacyConfirm name="thinkcentre" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveAttribute('data-dsl-button', 'danger');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('data-dsl-button', 'secondary');
  });

  it('the region has the focus when it appears (Enter without thinking never rejects: nothing is pressed), and both buttons call back', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<RejectCandidacyConfirm name="thinkcentre" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('region', { name: 'Reject thinkcentre?' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
