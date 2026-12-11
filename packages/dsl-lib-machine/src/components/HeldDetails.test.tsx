import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HeldDetails } from './HeldDetails.js';
import type { HeldRequestRow } from './HeldRequests.js';

// Only the fields HeldDetails reads.
const row = (extra: Partial<HeldRequestRow>): HeldRequestRow => ({ id: 'h1', peerText: 'laptop', peer: 'p', shell: 'sh', command: 'ls', secondsLeft: 60, askedText: 'just now', countText: '', nextCommand: '', nextWhere: '', ...extra }) as HeldRequestRow;

describe('HeldDetails sentences (ONE run of Text, the machine name is a child)', () => {
  it('Widens rights: the machine name is its own child of the same run', () => {
    render(<HeldDetails row={row({})} machine={{ name: 'sh' }} words="once" />);
    const line = screen.getByTestId('held-widening');
    expect(line).toHaveTextContent('Widens rights: every trusted peer may run this on sh, byte for byte, once.');
    expect(line.children).toHaveLength(1);
    const run = line.children[0] as HTMLElement;
    const [name, after] = Array.from(run.children) as HTMLElement[];
    expect(name?.textContent).toBe('sh');
    expect(after?.textContent).toBe(', byte for byte, once.');
  });

  it('Renews: only the machine name is monospace even when the shell has the same name (no splitting of the sentence by name)', () => {
    render(<HeldDetails row={row({ renewal: { note: 'n', entry: { command: 'x' } } as unknown as HeldRequestRow['renewal'] })} machine={{ name: 'sh' }} words="once" />);
    const line = screen.getByTestId('held-widening');
    expect(line).toHaveTextContent('Renews sh {"command":"x"} on sh (the used up or expired entry is replaced, its counter starts again), once.');
    expect(Array.from(line.querySelectorAll('span.font-mono')).map((s) => s.textContent)).toEqual(['sh']);
  });
});
