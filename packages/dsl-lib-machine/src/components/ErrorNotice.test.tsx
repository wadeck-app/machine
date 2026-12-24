import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ErrorNotice } from './ErrorNotice.js';

describe('ErrorNotice', () => {
  it('the plain words are in the red box, the technical text only after Show more', async () => {
    render(<ErrorNotice message={'Your signer extension is out of date. Nothing was signed.\n\nTechnical: refused (unknown-domain): domain "x"'} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your signer extension is out of date.');
    expect(screen.queryByText(/unknown-domain/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByText(/unknown-domain/)).toBeInTheDocument();
  });

  it('a message with no technical part has no fold', () => {
    render(<ErrorNotice message="Wrong passphrase." />);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
