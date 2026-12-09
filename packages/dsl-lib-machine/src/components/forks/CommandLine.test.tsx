import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MONO_STYLE } from '../../lib/styleTokens.js';
import { CommandLine } from './CommandLine.js';

describe('CommandLine', () => {
  it('shows the command as text, in the monospace stack of the module, and never as markup', () => {
    const { container } = render(<CommandLine>{'orch <b>logs</b>'}</CommandLine>);
    expect(container.textContent).toBe('orch <b>logs</b>');
    expect(container.querySelector('b')).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.fontFamily).toBe(String(MONO_STYLE.fontFamily).replace(/'/g, ''));
  });
});
