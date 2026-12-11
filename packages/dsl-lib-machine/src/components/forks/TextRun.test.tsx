import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextRun } from './TextRun.js';

describe('TextRun', () => {
  it('is a bold base-size run that breaks on words, as the name of a set', () => {
    const { container } = render(<TextRun size="base" weight="semibold" wrap="words" text="Toolbox" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.tagName).toBe('SPAN');
    expect(el.textContent).toBe('Toolbox');
    expect(el.className).toBe('break-words text-base font-semibold text-content');
  });

  it('wraps nested content and can break anywhere, with a muted tone', () => {
    const { container } = render(
      <TextRun wrap="all" tone="muted">
        <b>x</b>
      </TextRun>,
    );
    expect((container.firstElementChild as HTMLElement).className).toBe('break-all text-muted');
    expect(container.querySelector('b')?.textContent).toBe('x');
  });

  it('can break a long word at any point only when it has no other room (overflow-wrap anywhere: the min-content of the run is one character)', () => {
    const { container } = render(<TextRun wrap="anywhere" text="XDG_RUNTIME_DIR=/run/user/1000" />);
    expect((container.firstElementChild as HTMLElement).className).toBe('[overflow-wrap:anywhere]');
  });

  it('is text only: a text with markup characters is never interpreted', () => {
    const { container } = render(<TextRun text="<i>no</i>" />);
    expect(container.querySelector('i')).toBeNull();
    expect(container.textContent).toBe('<i>no</i>');
  });

  it('carries a test id and never a class when nothing is asked', () => {
    const { container } = render(<TextRun testId="t" text="a" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute('data-testid')).toBe('t');
    expect(el.hasAttribute('class')).toBe(false);
  });
});

describe('TextRun block', () => {
  it('can be a block of its own line', () => {
    const { container } = render(<TextRun block wrap="words">x</TextRun>);
    expect((container.firstElementChild as HTMLElement).className).toBe('block break-words');
  });
});

describe('TextRun as the trigger of a Tooltip', () => {
  it('keeps the aria-describedby that a Tooltip gives its child, so the tooltip describes the text', () => {
    const { container } = render(<TextRun aria-describedby="tip-1" text="a" />);
    expect((container.firstElementChild as HTMLElement).getAttribute('aria-describedby')).toBe('tip-1');
  });
});

describe('TextRun marginStart', () => {
  it('keeps a small space before it (a badge after a command)', () => {
    const { container } = render(<TextRun marginStart>x</TextRun>);
    expect((container.firstElementChild as HTMLElement).className).toBe('ml-2');
  });
});

describe('TextRun truncate', () => {
  it('stays on one line and shrinks, cut with an ellipsis', () => {
    const { container } = render(<TextRun wrap="truncate" text="a very long command" />);
    expect((container.firstElementChild as HTMLElement).className).toBe('min-w-0 truncate');
  });
});

describe('TextRun shrinkable', () => {
  it('can shrink under its content, with a tone', () => {
    const { container } = render(<TextRun shrinkable tone="muted" wrap="words" text="x" />);
    expect((container.firstElementChild as HTMLElement).className).toBe('min-w-0 break-words text-muted');
  });
});

describe('TextRun noShrink and focusable', () => {
  it('keeps its size in a row and can take the keyboard focus', () => {
    const { container } = render(<TextRun size="xs" tone="muted" noShrink focusable text="(this)" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toBe('shrink-0 text-xs text-muted');
    expect(el.getAttribute('tabindex')).toBe('0');
  });

  it('has no tab index unless asked', () => {
    const { container } = render(<TextRun text="x" />);
    expect((container.firstElementChild as HTMLElement).hasAttribute('tabindex')).toBe(false);
  });
});
