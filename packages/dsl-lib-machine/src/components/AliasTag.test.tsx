import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AllowSetEntry } from '../lib/allowSetFlow.js';
import { AllowSetEntries } from './AllowSetEntries.js';

// An entry that USES a command alias shows it as a tag in place of the `<@name>` token, never the blue pattern chip.

const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected: true, ...over });
const entries = [entry(1, { text: '<@flow> show', expanded: '/bin/flow show' }), entry(2, { text: 'plain command' }), entry(3, { text: 'run <@a> then <@b>' })];

const tagsOf = (label: string) => within(screen.getByRole('listitem', { name: label })).queryAllByTestId('alias-tag');

afterEach(cleanup);

describe('the alias tag of an entry', () => {
  it('replaces each <@name> token by a tag carrying the name; an entry without alias has none', () => {
    render(<AllowSetEntries entries={entries} ticked={new Set()} canAllow={false} onToggle={() => undefined} />);
    expect(tagsOf('Entry 1').map((t) => t.textContent)).toEqual(['<@flow>']);
    expect(tagsOf('Entry 3').map((t) => t.textContent)).toEqual(['<@a>', '<@b>']);
    expect(tagsOf('Entry 2')).toHaveLength(0);
  });
});
