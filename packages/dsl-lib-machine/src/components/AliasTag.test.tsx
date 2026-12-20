import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AllowSetEntry } from '../lib/allowSetFlow.js';
import { AliasTagDock } from './aliasTagVariant.js';
import { AllowSetEntries } from './AllowSetEntries.js';

// A/B `alias-tag`: an entry that USES a command alias carries a tag that is not the blue pattern chip, in the place its variant says, and the choice survives a reload (localStorage `ab.alias-tag`).

const entry = (index: number, over: Partial<AllowSetEntry> = {}): AllowSetEntry => ({ index, id: `e${index}`, shell: 'sh', text: `cmd ${index}`, kind: 'exact', hintText: '5 calls', status: 'new', pickable: true, selected: true, ...over });
const entries = [entry(1, { text: '<@flow> show', expanded: '/bin/flow show' }), entry(2, { text: 'plain command' }), entry(3, { text: 'run <@a> then <@b>' })];

const show = () => render(<AllowSetEntries entries={entries} ticked={new Set()} canAllow={false} onToggle={() => undefined} />);
const tagsOf = (label: string) => within(screen.getByRole('listitem', { name: label })).queryAllByTestId('alias-tag');

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('the alias tag of an entry, per variant', () => {
  it.each([
    ['badge', 'end'],
    ['inline', 'inline'],
    ['lead', 'lead'],
    ['solid', 'end'],
    ['both', 'lead'],
  ])('%s: the entry that uses an alias has a tag in the %s place, the entry that does not has none', (variant, place) => {
    window.localStorage.setItem('ab.alias-tag', variant);
    show();
    const tags = tagsOf('Entry 1');
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.map((t) => t.getAttribute('data-place'))).toContain(place);
    expect(tags.every((t) => t.getAttribute('data-variant') === variant)).toBe(true);
    expect(tagsOf('Entry 2')).toHaveLength(0);
  });

  it('the name of the alias is in the tag text, never only a colour (all variants but the lead mark of `both`)', () => {
    for (const variant of ['badge', 'inline', 'lead', 'solid']) {
      cleanup();
      window.localStorage.setItem('ab.alias-tag', variant);
      show();
      expect(tagsOf('Entry 1')[0]).toHaveTextContent('flow');
    }
  });

  it('inline replaces the token by the tag, the other variants keep the plain text', () => {
    window.localStorage.setItem('ab.alias-tag', 'inline');
    show();
    expect(within(screen.getByRole('listitem', { name: 'Entry 3' })).queryByText('<@a>', { selector: 'span' })).toBeNull();
    expect(tagsOf('Entry 3').map((t) => t.textContent)).toEqual(['@a', '@b']);
    cleanup();
    window.localStorage.setItem('ab.alias-tag', 'badge');
    show();
    expect(within(screen.getByRole('listitem', { name: 'Entry 1' })).getByText('<@flow> show')).toBeInTheDocument();
  });

  it('`both` has one mark before the command and one chip per alias inside it', () => {
    window.localStorage.setItem('ab.alias-tag', 'both');
    show();
    expect(tagsOf('Entry 3').map((t) => t.getAttribute('data-place'))).toEqual(['lead', 'inline', 'inline']);
  });

});

describe('the switcher of the A/B test', () => {
  it('shows the five variants in the module own dock when the host has none (the installed app), and the choice is stored', () => {
    render(<AliasTagDock />);
    for (const label of ['1 Badge', '2 Inline', '3 Lead', '4 Solid', '5 Both']) expect(screen.getByRole('button', { name: new RegExp(label) })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /4 Solid/ }));
    expect(window.localStorage.getItem('ab.alias-tag')).toBe('solid');
  });

  it('the entries follow the choice made in the dock, in the same page', () => {
    render(
      <>
        <AliasTagDock />
        <AllowSetEntries entries={entries} ticked={new Set()} canAllow={false} onToggle={() => undefined} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /3 Lead/ }));
    expect(tagsOf('Entry 1')[0]).toHaveAttribute('data-place', 'lead');
    fireEvent.click(screen.getByRole('button', { name: /1 Badge/ }));
    expect(tagsOf('Entry 1')[0]).toHaveAttribute('data-place', 'end');
  });
});
