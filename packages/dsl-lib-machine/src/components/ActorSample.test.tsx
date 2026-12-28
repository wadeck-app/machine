import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fieldRisk, fieldText } from '../lib/actorDeclarationSample.js';
import type { ActorDeclarationVariant } from './actorDeclarationVariant.js';
import { RequestsTable } from './RequestsTable.js';

const ALLOW = { available: true, machine: { uuid: '22222222-2222-4222-8222-222222222222', name: 'midgard2' }, note: '' };

const show = (variant: ActorDeclarationVariant, enabled = true) => {
  localStorage.setItem('ab.actor-declaration-rows', variant);
  return render(
    <AbExperiments enabled={enabled}>
      <RequestsTable selfUuid={ALLOW.machine.uuid} held={[]} refused={[]} allow={ALLOW} />
    </AbExperiments>,
  );
};

afterEach(() => localStorage.clear());

describe('actor declaration sample', () => {
  it('writes a field on one line and flags broad free text and large limits', () => {
    expect(fieldText({ name: 'details', required: false, type: { kind: 'string', charset: 'any text', max: 16000 } })).toBe('details? any text <= 16,000');
    expect(fieldText({ name: 'priority', required: true, type: { kind: 'enum', values: ['low', 'high'] } })).toBe('priority low|high');
    expect(fieldRisk({ kind: 'string', charset: 'any text', max: 4000 })?.label).toBe('Any text');
    expect(fieldRisk({ kind: 'int', min: 1, max: 86400 })?.label).toBe('Large limit');
    expect(fieldRisk({ kind: 'string', charset: 'a-z', max: 4000 })).toBeUndefined();
  });

  it('adds no row outside the dev server', () => {
    show('row', false);
    expect(screen.queryByText(/task daemon run/)).toBeNull();
  });

  it.each<[ActorDeclarationVariant, number]>([['row', 2], ['batch', 2], ['message', 6], ['one', 1], ['dialog', 2]])('variant %s adds %i rows with the risk badge and no field until asked', (variant, rows) => {
    show(variant);
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(rows);
    expect(screen.getAllByText(variant === 'row' || variant === 'dialog' ? 'Start command' : 'Runs code')).toHaveLength(rows);
    expect(screen.queryByText(/any text <=/)).toBeNull();
  });

  it.each<ActorDeclarationVariant>(['row', 'batch', 'message', 'one', 'dialog'])('variant %s: Allow opens the look-alike, signs nothing and calls no backend', (variant) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    show(variant);
    fireEvent.click(screen.getAllByRole('button', { name: 'Allow' })[0]!);
    expect(screen.getByText('Sample: nothing is signed.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign and allow' }));
    expect(screen.queryByText('Sample: nothing is signed.')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('says the fields are declared by the tool once the row is open', () => {
    show('row');
    fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[0]!);
    expect(screen.getByText(/Declared by the tool/)).toBeTruthy();
    expect(screen.getByText(/details\? any text <= 16,000/)).toBeTruthy();
  });

  it('keeps the start command ticked in the batch row and drops an unticked message from the dialog', () => {
    show('batch');
    fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[0]!);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select message task.list' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Allow' })[0]!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('create')).toBeTruthy();
    expect(within(dialog).queryByText('list')).toBeNull();
  });
});
