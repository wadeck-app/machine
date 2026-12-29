import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeldRequestRow } from './requestRows.js';
import { RequestsTable } from './RequestsTable.js';

// The narrow window (1024 px): jsdom has no layout, so this checks what changes; the fit itself is checked in a browser.
const ALLOW = { available: true, machine: { uuid: '22222222-2222-4222-8222-222222222222', name: 'midgard2' }, note: '' };
const held = (id: string, command: string, askedSecondsAgo: number): HeldRequestRow => ({ id, peerText: 'laptop', peer: '33333333-3333-4333-8333-333333333333', shell: 'sh', command, secondsLeft: 500, askedText: `${askedSecondsAgo}s`, askedSecondsAgo, countText: 'waiting now', nextCommand: '', nextWhere: '' });

const show = (narrow: boolean, actor = true) => {
  vi.stubGlobal('matchMedia', () => ({ matches: narrow, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const rows = [held('1', 'tool old', 300), held('2', 'tool new', 10)].map((r) => (actor ? { ...r, actorSample: { actor: 'task' } } : r));
  return render(<RequestsTable selfUuid={ALLOW.machine.uuid} held={rows} refused={[]} allow={ALLOW} />);
};

afterEach(() => vi.unstubAllGlobals());

describe('Requests table width', () => {
  it('has the sortable Asked column in a wide window', () => {
    show(false);
    expect(screen.getByRole('button', { name: 'Sort by Asked' })).toBeTruthy();
  });

  it('keeps the Asked column in a narrow window when there is no Actor column', () => {
    show(true, false);
    expect(screen.getByRole('button', { name: 'Sort by Asked' })).toBeTruthy();
  });

  it('shows the age under the state in a narrow window, the newest still first', () => {
    show(true);
    expect(screen.queryByRole('columnheader', { name: /Asked/ })).toBeNull();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]!.textContent).toContain('tool new');
    expect(rows[0]!.textContent).toMatch(/1\ds ago|1\d s ago/);
  });
});
