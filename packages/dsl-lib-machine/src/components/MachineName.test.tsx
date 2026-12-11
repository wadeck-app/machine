import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MachineName } from './MachineName.js';

describe('MachineName', () => {
  it('renders the name as text', () => {
    render(<MachineName name="thinkcentre" />);
    expect(screen.getByText('thinkcentre')).toBeInTheDocument();
  });

  it('is text only: markup in a name is never interpreted', () => {
    const { container } = render(<MachineName name="<b>x</b>" />);
    expect(container.querySelector('b')).toBeNull();
    expect(container).toHaveTextContent('<b>x</b>');
  });
});
