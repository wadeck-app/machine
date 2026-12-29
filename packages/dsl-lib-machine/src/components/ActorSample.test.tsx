import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import { assertInputDeclaration } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { checkInputPayload } from '@wadeck-app/machine-core/src/stdinInput.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_MESSAGES, type ActorVariant } from '../lib/actorSample.js';
import { RequestsTable } from './RequestsTable.js';

const ALLOW = { available: true, machine: { uuid: '22222222-2222-4222-8222-222222222222', name: 'midgard2' }, note: '' };
const VARIANTS: ActorVariant[] = ['badges', 'from', 'columns', 'viewer', 'grouped'];

const show = (variant: ActorVariant, enabled = true) => {
  localStorage.setItem('ab.actor-command', variant);
  return render(
    <AbExperiments enabled={enabled}>
      <RequestsTable selfUuid={ALLOW.machine.uuid} held={[]} refused={[]} allow={ALLOW} />
    </AbExperiments>,
  );
};
const allows = () => screen.getAllByRole('button', { name: 'Allow' });
const expand = (i: number) => fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[i]!);

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('actor command samples', () => {
  it('holds only payloads machine accepts: small and large, JSON and text, and none', () => {
    const kinds = SAMPLE_MESSAGES.map((m) => {
      if (m.stdin === undefined) return 'none';
      assertInputDeclaration(m.stdin.rule, m.command);
      const bytes = new TextEncoder().encode(m.stdin.payload);
      expect(checkInputPayload(bytes, m.stdin.rule)).toEqual({ ok: true });
      return `${m.stdin.rule.format} ${bytes.length > 20 * 1024 ? 'large' : 'small'}`;
    });
    expect(kinds.sort()).toEqual(['json large', 'json small', 'none', 'text large', 'text small']);
  });

  it('adds no row outside the dev server', () => {
    show('badges', false);
    expect(screen.queryByText('task create')).toBeNull();
  });

  it.each(VARIANTS)('variant %s: rows name the actor and show no payload block until asked', (variant) => {
    show(variant);
    expect(allows()).toHaveLength(variant === 'grouped' ? 2 : 5);
    // Where the actor is named, three times for the three commands of "task" (once when grouped).
    const named = { badges: () => screen.getAllByText('actor: task'), from: () => screen.getAllByText('actor: task'), columns: () => screen.getAllByText('task'), viewer: () => screen.getAllByRole('button', { name: /^Payload for task/ }), grouped: () => screen.getAllByText('actor: task') }[variant]();
    expect(named).toHaveLength(variant === 'grouped' ? 1 : 3);
    expect(screen.queryByTestId('actor-payload')).toBeNull();
  });

  it.each(VARIANTS)('variant %s: Allow opens the look-alike, signs nothing and calls no backend', (variant) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    show(variant);
    fireEvent.click(allows()[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Sample: nothing is signed.')).toBeTruthy();
    expect(within(dialog).getByText('task create')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign and allow' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<ActorVariant>(['badges', 'from', 'columns'])('variant %s: the open row shows the JSON indented, a large one cut at 4 KiB', (variant) => {
    show(variant);
    expand(0);
    expect(screen.getByTestId('actor-payload').textContent).toContain('\n  "title": "Fix the login page"');
    // Row 0 now reads "Collapse row": the first "Expand row" left is the second row.
    expand(0);
    expect(screen.getByText(/Cut: the first 4 KiB of/)).toBeTruthy();
  });

  it('shows an excerpt of the payload on the row in the "from" variant', () => {
    show('from');
    expect(screen.getByText(/^stdin: \{"title":"Fix the login page"/)).toBeTruthy();
  });

  it('has Actor and Payload columns in the "columns" variant', () => {
    show('columns');
    expect(screen.getByRole('columnheader', { name: 'Actor' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Payload' })).toBeTruthy();
    expect(screen.getByText('No payload')).toBeTruthy();
  });

  it('opens the payload in a dialog from the row in the "viewer" variant', () => {
    show('viewer');
    fireEvent.click(screen.getAllByRole('button', { name: /^Payload for task/ })[0]!);
    expect(within(screen.getByRole('dialog')).getByTestId('actor-payload').textContent).toContain('Fix the login page');
  });

  it('lists the commands of an actor in one row and leaves an unticked one out of the Allow ("grouped")', () => {
    show('grouped');
    expand(0);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select task import' }));
    fireEvent.click(allows()[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('task create')).toBeTruthy();
    expect(within(dialog).queryByText('task import')).toBeNull();
  });
});
