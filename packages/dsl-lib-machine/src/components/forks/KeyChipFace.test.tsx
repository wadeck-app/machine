import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeyChipFace } from './KeyChipFace.js';

const draw = (warning: boolean, onRead = () => undefined, onClick = () => undefined) =>
  render(<KeyChipFace warning={warning} label="Admin key menu, locks in 5 minutes" time="~5 min" timeChars={8} onClick={onClick} onRead={onRead} />);

describe('KeyChipFace', () => {
  it('is ONE button named by the label, with the word, the time of fixed width and two decorative icons', () => {
    const { container } = draw(false);
    const button = screen.getByRole('button', { name: 'Admin key menu, locks in 5 minutes' });
    expect(button.textContent).toBe('Unlocked ~5 min');
    const time = screen.getByTestId('key-time');
    expect(time.style.minWidth).toBe('8ch');
    expect(time.className).not.toContain('text-warning');
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
    expect(container.firstElementChild?.getAttribute('data-key-state')).toBe('ok');
  });

  it('puts the time on a surface pill and says warning under a minute', () => {
    const { container } = draw(true);
    expect(screen.getByTestId('key-time').className).toContain('bg-surface text-warning');
    expect(container.firstElementChild?.getAttribute('data-key-state')).toBe('warning');
  });

  it('tells the owner when the control is focused or pointed at, and clicks through', () => {
    const onRead = vi.fn();
    const onClick = vi.fn();
    draw(false, onRead, onClick);
    const button = screen.getByRole('button');
    fireEvent.focus(button);
    fireEvent.pointerEnter(button.parentElement as HTMLElement);
    expect(onRead).toHaveBeenCalledTimes(2);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
