import React from 'react';
import { render, screen } from '@testing-library/react';
import { AbExperiments } from '@wadeck-app/dsl-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { fieldRisk, SAMPLE_ACTORS, typeText } from '../lib/actorDeclarationSample.js';
import { ActorDeclarationSample } from './ActorDeclarationSample.js';
import type { ActorDeclarationVariant } from './actorDeclarationVariant.js';

afterEach(() => localStorage.clear());

describe('fieldRisk', () => {
  it('flags broad free text and large limits, not narrow values', () => {
    expect(fieldRisk({ kind: 'string', charset: 'any text', max: 4000 })?.level).toBe('danger');
    expect(fieldRisk({ kind: 'string', charset: 'any text', max: 200 })).toBeUndefined();
    expect(fieldRisk({ kind: 'string', charset: 'a-z 0-9 -', max: 4000 })).toBeUndefined();
    expect(fieldRisk({ kind: 'int', min: 1, max: 86400 })?.level).toBe('warning');
    expect(fieldRisk({ kind: 'int', min: 0, max: 10 })).toBeUndefined();
    expect(fieldRisk({ kind: 'bool' })).toBeUndefined();
  });

  it('writes a type as one readable phrase', () => {
    expect(typeText({ kind: 'string', charset: 'any text', max: 16000 })).toBe('string, any text, max 16,000 chars');
    expect(typeText({ kind: 'int', min: 1, max: 500 })).toBe('int 1 to 500');
    expect(typeText({ kind: 'enum', values: ['a', 'b'] })).toBe('one of: a | b');
  });
});

describe('ActorDeclarationSample', () => {
  it('shows nothing outside the dev server', () => {
    const { container } = render(<AbExperiments enabled={false}><ActorDeclarationSample /></AbExperiments>);
    expect(container.textContent).toBe('');
  });

  it.each<ActorDeclarationVariant>(['risk', 'table', 'cards', 'signature', 'walkthrough'])('variant %s says it is a sample and labels the text of the tool', (variant) => {
    localStorage.setItem('ab.actor-declaration', variant);
    render(<AbExperiments enabled><ActorDeclarationSample /></AbExperiments>);
    expect(screen.getByText(/SAMPLE/)).toBeTruthy();
    // The walkthrough shows the wake commands first, the descriptions come in its last step.
    expect(screen.getAllByText(new RegExp(SAMPLE_ACTORS[0]!.wakeCommand)).length).toBeGreaterThan(0);
    if (variant !== 'walkthrough') expect(screen.getAllByText(/declared by the tool/i).length).toBeGreaterThan(0);
  });
});
