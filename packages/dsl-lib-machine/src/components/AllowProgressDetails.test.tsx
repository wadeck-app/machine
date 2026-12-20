import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { initialProgress, reduceProgress, type ProgressRecord } from '../lib/allowProgress.js';
import { AllowProgressDetails } from './AllowProgressDetails.js';

// The content of the Details disclosure of a request: the vertical steps with their state in words, and the long explanation, said ONCE.

const T0 = 1_000_000;
const CAUSE = "thinkcentre's clock is 3 min behind this machine (its time 10:00:00, this machine 10:03:00): fix its time sync (Linux: `timedatectl status`)";
const inbox = { ok: true as const, delivery: 'inbox' as const, target: { uuid: 'u', name: 'thinkcentre' }, version: 4, fallback: { code: 'refused', cause: CAUSE }, deliveryText: { tone: 'warning' as const, text: `thinkcentre did not take the document directly: stored in the relay inbox, it installs it when it comes back (next poll within 60 s). Cause: ${CAUSE}` } };

function waiting(): ProgressRecord {
  let r = initialProgress({ machineName: 'thinkcentre', held: true, now: T0 });
  r = reduceProgress(r, { type: 'signed' }, T0);
  return reduceProgress(r, { type: 'result', result: inbox }, T0 + 1000);
}

describe('AllowProgressDetails', () => {
  it('lists the four steps with their state in words (the VerticalTimeline of dsl-ui: title, then the state, then the detail)', () => {
    render(<AllowProgressDetails record={waiting()} />);
    const steps = screen.getByTestId('allow-progress-steps');
    expect(within(steps).getByRole('list', { name: 'Steps of the request' })).toBeInTheDocument();
    expect(within(steps).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      expect.stringMatching(/^Signeddone$/),
      expect.stringMatching(/^Stored on the relaydone$/),
      expect.stringMatching(/^thinkcentre installs the policy.*in progress.*next inbox poll/),
      expect.stringMatching(/^The held command is releasedpending$/),
    ]);
    expect(within(steps).getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'step');
  });

  it('is a polite live region: nothing is announced at first, then a step that changes state is announced by its title and its new state', () => {
    const { rerender } = render(<AllowProgressDetails record={waiting()} />);
    const live = screen.getAllByRole('status').find((e) => e.getAttribute('data-part') === 'live-region') as HTMLElement;
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toBeEmptyDOMElement();
    rerender(<AllowProgressDetails record={reduceProgress(waiting(), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 2000)} />);
    expect(live).toHaveTextContent('thinkcentre installs the policy: not needed. The held command was not released: failed');
  });

  it('draws a failed step as failed (danger), not as a pending one', () => {
    render(<AllowProgressDetails record={reduceProgress(waiting(), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 2000)} />);
    const failed = screen.getAllByRole('listitem').find((i) => i.getAttribute('data-status') === 'failed');
    expect(failed).toBeDefined();
    expect(failed).toHaveTextContent(/failed/);
  });

  it('carries the long explanation (with the fix) once, and the policy version with the CLI command that lists it', () => {
    render(<AllowProgressDetails record={waiting()} />);
    expect(screen.getAllByText(/fix its time sync/)).toHaveLength(1);
    expect(screen.getByText(/Policy version 4/)).toHaveTextContent('`machine allowed thinkcentre` lists it');
  });

  it('does not repeat the cause of a failed step: the row above the stepper says it', () => {
    const r = reduceProgress(waiting(), { type: 'hold', answer: { state: 'ended', outcome: 'denied' } }, T0 + 2000);
    render(<AllowProgressDetails record={r} />);
    expect(screen.getByText(/not released/i)).toBeInTheDocument();
    expect(screen.queryByText(/denied: nothing ran/)).toBeNull();
  });

  it('says it when the page could not ask the daemon, and that it asks again', () => {
    render(<AllowProgressDetails record={reduceProgress(waiting(), { type: 'poll-error', message: 'daemon unreachable' }, T0 + 3000)} />);
    // The machine name is a child Text of the sentence: the whole run is read as one text.
    expect(document.body).toHaveTextContent(/The page could not ask thinkcentre just now \(daemon unreachable\); it asks again\./);
  });

  it('announces the poll error to screen readers: the region is on the page before the error comes, then its text changes', () => {
    const { rerender } = render(<AllowProgressDetails record={waiting()} />);
    const region = screen.getAllByRole('status').find((e) => e.getAttribute('data-part') !== 'live-region' && e.textContent === '') as HTMLElement;
    expect(region).toHaveAttribute('aria-live', 'polite');
    rerender(<AllowProgressDetails record={reduceProgress(waiting(), { type: 'poll-error', message: 'daemon unreachable' }, T0 + 3000)} />);
    expect(region).toHaveTextContent(/The page could not ask thinkcentre just now \(daemon unreachable\)/);
  });

  it('names the machine', () => {
    render(<AllowProgressDetails record={waiting()} />);
    const names = screen.getAllByText('thinkcentre');
    expect(names.length).toBeGreaterThan(0);
  });
});
