import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LabelledStack } from './LabelledStack.js';

describe('LabelledStack', () => {
  it('is a column of the given gap, a div by default, with its accessible name and test id on the element itself', () => {
    render(
      <LabelledStack label="Answers" testId="the-stack" gap="1">
        <span>a</span>
        <span>b</span>
      </LabelledStack>,
    );
    const el = screen.getByTestId('the-stack');
    expect(el.tagName).toBe('DIV');
    expect(el.getAttribute('aria-label')).toBe('Answers');
    expect(el.className).toBe('flex flex-col gap-1');
    expect(el.children).toHaveLength(2);
  });

  it('is a list item, a list or a section when asked, and keeps role and id', () => {
    const { container } = render(
      <ul>
        <LabelledStack as="li" label="Row" role="group" id="row-1">
          x
        </LabelledStack>
      </ul>,
    );
    const li = container.querySelector('li');
    expect(li?.getAttribute('role')).toBe('group');
    expect(li?.id).toBe('row-1');
    expect(li?.className).toBe('flex flex-col');
    expect(render(<LabelledStack as="section" label="S">y</LabelledStack>).container.querySelector('section')).not.toBeNull();
    expect(render(<LabelledStack as="ul" label="L">y</LabelledStack>).container.querySelector('ul')?.className).toBe('m-0 list-none p-0 flex flex-col');
  });

  it('lays a row out with wrap, alignment, justification and a separate horizontal gap', () => {
    render(
      <LabelledStack direction="row" wrap align="baseline" justify="between" gapX="2" testId="r">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('r').className).toBe('flex flex-wrap items-baseline justify-between gap-x-2');
  });

  it('has no accessible name and no role when none is given', () => {
    render(<LabelledStack testId="bare">x</LabelledStack>);
    const el = screen.getByTestId('bare');
    expect(el.hasAttribute('aria-label')).toBe(false);
    expect(el.hasAttribute('role')).toBe(false);
  });
});

describe('LabelledStack block and inline', () => {
  it('is a plain element with no class at all when it is a block', () => {
    render(
      <LabelledStack direction="block" id="panel" testId="b">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('b').hasAttribute('class')).toBe(false);
    expect(screen.getByTestId('b').id).toBe('panel');
  });

  it('is inline and centres itself on the line of its row when inlineCentered', () => {
    render(
      <LabelledStack inlineCentered direction="block" testId="c">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('c').className).toBe('inline-flex self-center');
  });
});

describe('LabelledStack pushEnd', () => {
  it('moves itself to the end of its row with an auto start margin', () => {
    render(
      <LabelledStack direction="row" wrap align="end" gapX="6" gapY="2" pushEnd testId="p">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('p').className).toBe('flex flex-wrap items-end gap-x-6 gap-y-2 ml-auto');
  });
});

describe('LabelledStack inset', () => {
  it('keeps room around its content when inset (the bar of filters above a table)', () => {
    render(
      <LabelledStack direction="row" wrap align="center" gapX="3" inset testId="i">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('i').className).toBe('flex flex-wrap items-center gap-x-3 px-3 py-2');
  });
});

describe('LabelledStack noShrink, textSm and live', () => {
  it('does not shrink in a row', () => {
    render(
      <LabelledStack direction="block" noShrink testId="n">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('n').className).toBe('shrink-0');
  });

  it('sets the small text size of the list it holds, so a checkbox label reads at that size', () => {
    render(
      <LabelledStack as="ul" gap="1" textSm testId="t">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('t').className).toBe('m-0 list-none p-0 flex flex-col gap-1 text-sm');
  });

  it('is a polite live region when asked, so a changing summary is read without moving the focus', () => {
    render(
      <LabelledStack direction="block" live testId="l">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('l').getAttribute('aria-live')).toBe('polite');
  });
});

describe('LabelledStack shrinkable and reveal', () => {
  it('can shrink under its content without taking the room left', () => {
    render(
      <LabelledStack direction="block" shrinkable testId="s">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('s').className).toBe('min-w-0');
  });

  it('is drawn on hover or keyboard focus of the card only, and stays in the DOM', () => {
    render(
      <LabelledStack direction="block" noShrink reveal testId="r">
        <button type="button">Go</button>
      </LabelledStack>,
    );
    const el = screen.getByTestId('r');
    expect(el.className).toBe('shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100');
    expect(el.querySelector('button')).not.toBeNull();
  });
});

describe('LabelledStack textXs', () => {
  it('sets the extra small text size for what it holds', () => {
    render(
      <LabelledStack direction="row" gap="1.5" shrinkable textXs align="center" testId="x">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('x').className).toBe('flex items-center gap-1.5 min-w-0 text-xs');
  });
});

describe('LabelledStack nav', () => {
  it('can be a navigation landmark with its name', () => {
    render(
      <LabelledStack as="nav" direction="row" wrap align="center" gap="2" label="Pages of the activity">
        x
      </LabelledStack>,
    );
    expect(screen.getByRole('navigation', { name: 'Pages of the activity' }).className).toBe('flex flex-wrap items-center gap-2');
  });
});

describe('LabelledStack status and growBasis', () => {
  it('carries a data-status the tests and the page read', () => {
    render(
      <LabelledStack direction="block" status="done" testId="st">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('st').getAttribute('data-status')).toBe('done');
  });

  it('takes the room left but wraps under a 12 rem basis', () => {
    render(
      <LabelledStack direction="block" growBasis testId="gb">
        x
      </LabelledStack>,
    );
    expect(screen.getByTestId('gb').className).toBe('min-w-0 flex-1 basis-48');
  });
});

describe('LabelledStack paragraph, form, label and span', () => {
  it('can be a paragraph, a form with its submit handler, a label or a span', () => {
    let submitted = 0;
    const { container } = render(
      <div>
        <LabelledStack as="p" direction="block" breakWords="words" textSm testId="p">x</LabelledStack>
        <LabelledStack as="form" label="Sign" ruleAbove onSubmit={(e) => { e.preventDefault(); submitted += 1; }}>y</LabelledStack>
        <LabelledStack as="label" direction="row" align="center" gap="2" pushEnd textXs muted testId="l">z</LabelledStack>
        <LabelledStack as="span" direction="block" srOnly role="status" live testId="s">w</LabelledStack>
      </div>,
    );
    expect(screen.getByTestId('p').tagName).toBe('P');
    expect(screen.getByTestId('p').className).toBe('text-sm break-words');
    const form = container.querySelector('form') as HTMLFormElement;
    expect(form.className).toBe('flex flex-col border-t border-border pt-2');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(submitted).toBe(1);
    expect(screen.getByTestId('l').tagName).toBe('LABEL');
    expect(screen.getByTestId('l').className).toBe('flex items-center gap-2 ml-auto text-xs text-muted');
    expect(screen.getByTestId('s').tagName).toBe('SPAN');
    expect(screen.getByTestId('s').className).toBe('sr-only');
    expect(screen.getByTestId('s').getAttribute('role')).toBe('status');
  });
});

describe('LabelledStack hidden, reserve, spaceBelow, width, group, inline, data, ref and minHeightPx', () => {
  it('keeps its children mounted but hidden', () => {
    render(<LabelledStack direction="block" hidden testId="h"><b>kept</b></LabelledStack>);
    expect(screen.getByTestId('h').hasAttribute('hidden')).toBe(true);
    expect(screen.getByTestId('h').querySelector('b')).not.toBeNull();
  });

  it('reserves two lines, leaves room under itself and takes a fixed width from typed props only', () => {
    render(<LabelledStack direction="block" reserve spaceBelow width="48" testId="r">x</LabelledStack>);
    expect(screen.getByTestId('r').className).toBe('min-h-16 mb-4 w-48');
    render(<LabelledStack direction="block" width="rail" testId="rail">x</LabelledStack>);
    expect(screen.getByTestId('rail').className).toBe('w-44 shrink-0 xl:w-52');
    render(<LabelledStack direction="block" width="40" testId="w40">x</LabelledStack>);
    expect(screen.getByTestId('w40').className).toBe('w-40');
  });

  it('is the group of the reveal elements and can sit inline', () => {
    render(<LabelledStack direction="block" group testId="g">x</LabelledStack>);
    expect(screen.getByTestId('g').className).toBe('group');
    render(<LabelledStack as="span" direction="row" inline align="center" gap="0.5" noShrink testId="i">x</LabelledStack>);
    expect(screen.getByTestId('i').className).toBe('inline-flex items-center gap-0.5 shrink-0');
  });

  it('carries data attributes, gives its ref and keeps a minimum height', () => {
    const ref = React.createRef<HTMLElement>();
    render(<LabelledStack ref={ref} direction="block" minHeightPx={120} data={{ 'data-broad': 'true' }} testId="d">x</LabelledStack>);
    const el = screen.getByTestId('d');
    expect(ref.current).toBe(el);
    expect(el.getAttribute('data-broad')).toBe('true');
    expect(el.style.minHeight).toBe('120px');
  });
});
