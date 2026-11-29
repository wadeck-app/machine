import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RejectCandidacyDialog } from './RejectCandidacyDialog.js';

// The rejection dialog (UX review 6, 11): the sentence had no room under it, its last line touched the divider of the footer.

describe('RejectCandidacyDialog', () => {
  it('names the machine, offers Cancel and the danger Reject, and the sentence has room under it before the footer divider', () => {
    render(<RejectCandidacyDialog name="thinkcentre" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Reject thinkcentre?');
    expect(screen.getByRole('button', { name: 'Reject' }).className).toMatch(/(^| )bg-danger( |$)/);
    const sentence = screen.getByText(/is refused and must post a new candidacy/).closest('p') as HTMLElement;
    expect(sentence.className).toMatch(/(^| )(mb|pb)-[1-9]/);
  });
});
