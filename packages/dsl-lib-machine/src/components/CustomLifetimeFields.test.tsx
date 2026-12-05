import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LifetimeChoice } from '../lib/lifetimeChoice.js';
import { CustomLifetimeFields } from './CustomLifetimeFields.js';

// The "Custom" lifetime form shared by the held card, the Allow dialog, the batch bar and the Allowed "Change lifetime" dialog: one compact line, a short field.

const CUSTOM: LifetimeChoice = { kind: 'custom', customKind: 'duration', customText: '' };

function Host({ start, problem = null }: { start: LifetimeChoice; problem?: string | null }) {
  const [choice, setChoice] = useState(start);
  return (
    <>
      <CustomLifetimeFields choice={choice} onChange={setChoice} problem={problem} />
      <output data-testid="state">{JSON.stringify(choice)}</output>
    </>
  );
}

describe('CustomLifetimeFields', () => {
  it('renders nothing while the choice is not custom', () => {
    const { container } = render(<CustomLifetimeFields choice={{ kind: '1h', customKind: 'duration', customText: '' }} onChange={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a duration: a short field named Duration with the format under it, never in the label', () => {
    render(<Host start={CUSTOM} />);
    const field = screen.getByLabelText('Duration');
    expect(field).toHaveAttribute('placeholder', '30m');
    expect(field).toHaveAccessibleDescription('e.g. 30m, 2h, 7d, max 365d');
    expect(screen.getByLabelText('Limit by')).toHaveValue('duration');
  });

  it('calls: the field is named Number of calls with the range under it, and switching the kind clears the text', async () => {
    render(<Host start={{ ...CUSTOM, customText: '30m' }} />);
    await userEvent.selectOptions(screen.getByLabelText('Limit by'), 'calls');
    const field = screen.getByLabelText('Number of calls');
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription('1 to 10000');
    await userEvent.type(field, '3');
    expect(screen.getByTestId('state')).toHaveTextContent('"customKind":"calls","customText":"3"');
  });

  it('shows an invalid typed text as an alert and a problem given by the owner', () => {
    const { rerender } = render(<CustomLifetimeFields choice={{ ...CUSTOM, customText: 'abc' }} onChange={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/must be digits then s, m, h or d/);
    rerender(<CustomLifetimeFields choice={CUSTOM} onChange={() => undefined} problem="Enter a duration: x. Nothing was signed." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a duration');
  });

  it('shows no alert for a valid text', () => {
    render(<CustomLifetimeFields choice={{ ...CUSTOM, customText: '2h' }} onChange={() => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('disabled freezes both controls', () => {
    render(<CustomLifetimeFields choice={{ ...CUSTOM, customText: '2h' }} onChange={() => undefined} disabled />);
    expect(screen.getByLabelText('Limit by')).toBeDisabled();
    expect(screen.getByLabelText('Duration')).toBeDisabled();
  });
});
