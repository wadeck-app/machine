import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { GrantList } from './GrantList.js';

// MACH-211 (T4): the block of the Allow dialog that names what is signed.

const STDIN = { format: 'json', chars: ['alnum'], maxBytes: 65536 } as never;

describe('GrantList', () => {
  it('names the machine, the shell and the exact text of one entry', () => {
    render(<GrantList machine="thinkcentre" entries={[{ shell: 'sh', text: 'systemctl status nginx', widened: false }]} />);
    const block = screen.getByTestId('grant-list');
    expect(block).toHaveTextContent('On thinkcentre');
    expect(within(block).getByText('systemctl status nginx')).toBeVisible();
    expect(block).toHaveTextContent('sh');
    expect(within(block).queryByText(/Also matches/)).toBeNull();
  });

  it('a typed template says it also matches other commands of the same form', () => {
    render(<GrantList machine="m" entries={[{ shell: 'sh', text: 'systemctl status <unit:name(dot)>', widened: true }]} />);
    expect(screen.getByText(/Also matches other commands of the same form/)).toBeVisible();
  });

  it('shows the stdin rule of an entry that has one', () => {
    render(<GrantList machine="m" entries={[{ shell: 'sh', text: 'jq .', widened: false, stdin: STDIN }]} />);
    expect(screen.getByTestId('stdin-badge')).toBeVisible();
  });

  it('says which actor receives an entry and how it is started', () => {
    render(<GrantList machine="m" entries={[{ shell: 'sh', text: 'task sync', widened: false, actorLine: 'message to actor "task" (not run in a shell), starts ["x"]' }]} />);
    expect(screen.getByText('message to actor "task" (not run in a shell), starts ["x"]')).toBeVisible();
  });

  it('groups each entry when there are several', () => {
    render(<GrantList machine="m" entries={[{ shell: 'sh', text: 'df -h', widened: false }, { shell: 'sh', text: 'uptime', widened: false }]} />);
    expect(screen.getAllByTestId('grant-entry')).toHaveLength(2);
  });
});

// MACH-255: the shell and the legend are said once; a long set folds what is routine.
describe('GrantList of a large set (MACH-255)', () => {
  const exact = (text: string) => ({ shell: 'sh', text, widened: false });
  const typed = (text: string) => ({ shell: 'sh', text, widened: true });
  const thirteen = [
    exact('uname -a'), exact('df -h'), exact('uptime'), exact('flow status'),
    ...Array.from({ length: 9 }, (_, i) => typed(`flow show <f${i}:name(dot)>`)),
  ];

  it('says the widening legend once and the shell once', () => {
    render(<GrantList machine="mac-m2" entries={thirteen} />);
    expect(screen.getAllByText(/Also matches other commands of the same form/)).toHaveLength(1);
    expect(screen.getAllByText('Shell: sh')).toHaveLength(1);
  });

  it('lists the wildcard and unrecognised entries and folds the recognised read-only ones behind one control', async () => {
    render(<GrantList machine="mac-m2" entries={thirteen} />);
    expect(screen.getByText('flow status')).toBeVisible();
    expect(screen.getAllByText(/^flow show </)).toHaveLength(9);
    const fold = screen.getByText('Show 3 read-only commands');
    expect(fold).toBeVisible();
    await userEvent.click(fold);
    expect(screen.getByText('uname -a')).toBeVisible();
  });

  it('keeps the shell per entry when they differ', () => {
    render(<GrantList machine="m" entries={[exact('a'), { shell: 'cmd', text: 'b', widened: false }]} />);
    expect(screen.getByText('Shell: sh')).toBeVisible();
    expect(screen.getByText('Shell: cmd')).toBeVisible();
  });
});
