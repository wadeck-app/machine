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

  it('keeps the SAME footprint in both states: the pill differs by colours only, no negative margin on the word side, the padding cancelled on the arrow side', () => {
    const classesOf = (warning: boolean): string[] => {
      const { unmount } = draw(warning);
      const classes = screen.getByTestId('key-time').className.split(' ').filter((c) => c !== '');
      unmount();
      return classes;
    };
    const ok = classesOf(false);
    const warn = classesOf(true);
    const colours = ['bg-surface', 'text-warning'];
    expect(warn.filter((c) => !colours.includes(c))).toEqual(ok);
    // A negative margin on the left cancelled the gap and put the pill flush against "Unlocked"; the right padding stays cancelled (no gap before the arrow).
    expect(ok).not.toContain('-mx-1');
    expect(ok).not.toContain('-ml-1');
    expect(ok).toContain('px-1');
    expect(ok).toContain('-mr-1');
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
