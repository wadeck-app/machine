// @vitest-environment jsdom
import React from 'react';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StdinBadge } from '../components/StdinBadge.js';
import { declarationFlags } from './inputFlags.js';
import { stdinNotice } from './stdinNotice.js';

const strict: InputDeclaration = { format: 'json', maxBytes: 65536, chars: ['letters', 'json'], fields: [{ key: 'id', type: { kind: 'uuid' } }] };

describe('the field list of a declaration on the page', () => {
  it('is never turned into flags', () => {
    expect(() => declarationFlags(strict)).toThrow(/field list/);
  });

  it('is named by the notice', () => {
    const n = stdinNotice(strict);
    expect(n.label).toContain('listed fields only');
    // The open row draws the list as a table: the line only says there is one.
    expect(n.detail).toContain('listed fields only');
    expect(n.detail).not.toContain('id: uuid');
  });

  it('is written in full next to the badge of an approval screen', () => {
    const { container } = render(<StdinBadge decl={strict} tipOnBadge />);
    expect(container.textContent).toContain('Only the fields: id: uuid');
  });
});
