import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DecideDetails } from './DecideDetails.js';
import { DetailPanel } from './DetailPanel.js';
import { FactLines } from './FactLines.js';
import { SummaryLine } from './SummaryLine.js';
import { WhoBadge } from './WhoBadge.js';
import type { AllowedEntryData } from './AllowedList.js';
import { describedTip } from '../testTooltip.js';

// The pieces of the A/B variants of the row detail (allowed-detail): each shows the facts of lib/allowedDetail, the decisions only where this machine can sign.

const row = { key: 'k', listLabel: 'default', listTitle: 'Default list', peerName: '', peerUuid: '', index: 3, shell: 'sh', text: 'ls -la', typed: false, lifetimeText: '3 of 5 calls left', limited: true, limitNote: '', maxCalls: 5, expiresAt: null,
  lastUsedAt: 5, lastUsedSort: 5, lastUsedText: '2 h ago', lastUsedNote: '', removeCommand: 'machine admin allow x --remove --index 3' } as AllowedEntryData;

describe('allowed-detail variant pieces', () => {
  it('lean: one line per fact, the withdraw command only on a read-only machine', () => {
    const { rerender } = render(<FactLines row={row} canEdit />);
    expect(screen.getByText('every trusted peer')).toBeInTheDocument();
    expect(screen.queryByText('machine admin allow x --remove --index 3')).toBeNull();
    rerender(<FactLines row={row} canEdit={false} />);
    expect(screen.getByText('machine admin allow x --remove --index 3')).toBeInTheDocument();
  });

  it('decide: the two decisions are in the detail, named with the command, and call back with the row', async () => {
    const onAction = vi.fn();
    render(<DecideDetails row={row} canEdit onAction={onAction} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete ls -la' }));
    expect(onAction).toHaveBeenCalledWith('delete', row);
    expect(screen.getByRole('button', { name: 'Change lifetime of ls -la' })).toBeInTheDocument();
  });

  it('decide: no decision where this machine cannot sign', () => {
    render(<DecideDetails row={row} canEdit={false} onAction={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('line: the summary under the command, the place of the entry in its tooltip', () => {
    render(<SummaryLine row={row} canEdit />);
    expect(describedTip(screen.getByText('every trusted peer | 3 of 5 calls left | used 2 h ago'))).toBe('Default list, place #3.');
  });

  it('chips: a badge with the who, the tooltip holds the place and the withdraw command of a read-only machine', () => {
    render(<WhoBadge row={row} canEdit={false} />);
    expect(screen.getByText('every peer')).toBeInTheDocument();
    expect(describedTip(screen.getByText('every peer'))).toBe('Default list, place #3. Withdraw: machine admin allow x --remove --index 3.');
  });

  it('panel: the facts, the decisions and a Close that calls back', async () => {
    const onClose = vi.fn();
    render(<DetailPanel row={row} canEdit onAction={vi.fn()} onClose={onClose} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close the panel' }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Panel of ls -la' })).toBeInTheDocument();
  });
});
