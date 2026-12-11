import React from 'react';

/**
 * @fork
 * @upstream LabelledStack
 * @lacks what VerticalStack and HorizontalStack (dsl-ui 493: as div, ul, ol, li, section, nav; role; ariaLabel; id; data-*, so a test id is `data-testid`) still do not carry: a plain block element (no flex: most of the remaining uses), the elements p, span, label and form, a ref, onSubmit and onKeyDown, the extra roles (note), the cross-axis alignment of a column (align start), a column or gap on one axis, and the typed looks below (text size, muted, no-shrink, grow, sr-only, live region, reveal on hover, fixed widths, hidden...); every remaining call site needs one of them (checked one by one against 493), the ones that need only what 493 has use the standard stacks
 * @considered VerticalStack, HorizontalStack, Card, ListRow
 */

// One element that lays its children out in a column or a row (the same flex classes as VerticalStack / HorizontalStack) and that
// the page can name: the owner and the tests find a card by its aria-label, a group of buttons by its role.
// The classes are chosen by typed props, never passed in: a caller cannot make it look like anything else.

type Gap = '0.5' | '1' | '1.5' | '2' | '3' | '4';
type GapAxis = '1' | '2' | '3' | '4' | '6';

export interface LabelledStackProps {
  /** The element: a div by default; li inside a list, ul for a list, section for a titled block, p for a paragraph, form, label for a text around a control, span inside a line of text. */
  as?: 'div' | 'li' | 'ul' | 'section' | 'nav' | 'p' | 'form' | 'label' | 'span';
  /** `column` by default; `block` is a plain element with no flex at all (a list item that only holds a card, a panel with an id). */
  direction?: 'row' | 'column' | 'block';
  /** A row moves to the next line when it is too narrow. */
  wrap?: boolean;
  align?: 'start' | 'center' | 'end' | 'baseline';
  justify?: 'between' | 'end';
  gap?: Gap;
  gapX?: GapAxis;
  gapY?: GapAxis;
  /** The accessible name (aria-label). */
  label?: string;
  role?: string;
  id?: string;
  testId?: string;
  /** Room around the content (a bar of filters above a table). */
  inset?: boolean;
  /** Does not shrink in a row. */
  noShrink?: boolean;
  /** The extra small text size (text-xs) for what it holds. */
  textXs?: boolean;
  /** The small text size (text-sm) for what it holds. */
  textSm?: boolean;
  /** A polite live region: a text that changes is read without moving the focus. */
  live?: boolean;
  /** Can shrink under its content (min-w-0) without taking the room left. */
  shrinkable?: boolean;
  /** Drawn on hover or keyboard focus of the card that holds it (the card is a group); it stays in the DOM and in the tab order. */
  reveal?: boolean;
  /** The state the element shows, read by the page and the tests (data-status). */
  status?: string;
  /** Takes the room left and wraps to its own line under 12 rem (a text next to a row of badges). */
  growBasis?: boolean;
  /** Moves the element to the end of its row (an auto start margin). */
  pushEnd?: boolean;
  /** Lets the element take the room left and shrink under its content (a flex child). */
  grow?: boolean;
  /** Sits on the line of the text around it (inline-flex) and centres itself on it, whatever the baseline alignment of the row (an icon Checkbox). */
  inlineCentered?: boolean;
  /** Not drawn and not read (the hidden attribute): its fields stay mounted. */
  hidden?: boolean;
  /** The muted text colour for what it holds. */
  muted?: boolean;
  /** Read by a screen reader and not drawn (sr-only): a status line that says what was done. */
  srOnly?: boolean;
  /** `words` breaks a long word at the edge, `all` breaks anywhere (a path or a hash). */
  breakWords?: 'words' | 'all';
  /** A thin line above it and room under the line (a form that follows a card body). */
  ruleAbove?: boolean;
  /** Keeps the room of two lines of notice, so an alert that appears does not move what is under it. */
  reserve?: boolean;
  /** Room under it (one rem): a text above the footer of a card. */
  spaceBelow?: boolean;
  /** A fixed width: 40 and 48 are 10 and 12 rem, `rail` is the 11 rem column (13 rem from the xl breakpoint) of a timeline beside a table. */
  width?: '40' | '48' | 'rail';
  /** The card that holds `reveal` elements: they show when the pointer or the focus is anywhere in it. */
  group?: boolean;
  /** Sits in the line of text around it (inline-flex) with no vertical centring of its own. */
  inline?: boolean;
  /** Takes the width of what holds it and asks for none (w-0 min-w-full): a long text that cannot break, or a truncated one, inside never widens a table cell, so never the table (the open row of a table). */
  contained?: boolean;
  /** The height it keeps while its content is replaced (px). */
  minHeightPx?: number;
  /** Data attributes the page and the tests read (data-broad, data-key-state). */
  data?: Record<`data-${string}`, string>;
  onSubmit?: React.FormEventHandler<HTMLElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  children?: React.ReactNode;
}

// Full class names: Tailwind reads the source text.
// @formatter:off
const GAP: Record<Gap, string> = { '0.5': 'gap-0.5', '1': 'gap-1', '1.5': 'gap-1.5', '2': 'gap-2', '3': 'gap-3', '4': 'gap-4' };
const GAP_X: Record<GapAxis, string> = { '1': 'gap-x-1', '2': 'gap-x-2', '3': 'gap-x-3', '4': 'gap-x-4', '6': 'gap-x-6' };
const GAP_Y: Record<GapAxis, string> = { '1': 'gap-y-1', '2': 'gap-y-2', '3': 'gap-y-3', '4': 'gap-y-4', '6': 'gap-y-6' };
const ALIGN: Record<NonNullable<LabelledStackProps['align']>, string> = { start: 'items-start', center: 'items-center', end: 'items-end', baseline: 'items-baseline' };
const JUSTIFY: Record<NonNullable<LabelledStackProps['justify']>, string> = { between: 'justify-between', end: 'justify-end' };
const WIDTH: Record<NonNullable<LabelledStackProps['width']>, string> = { '40': 'w-40', '48': 'w-48', rail: 'w-44 shrink-0 xl:w-52' };
// @formatter:on

export const LabelledStack = React.forwardRef<HTMLElement, LabelledStackProps>(function LabelledStack(
  { as = 'div', direction = 'column', wrap = false, align, justify, gap, gapX, gapY, label, role, id, testId, grow = false, inlineCentered = false, pushEnd = false, inset = false, noShrink = false, textXs = false, textSm = false, live = false, shrinkable = false, reveal = false, status, growBasis = false, hidden = false, muted = false, srOnly = false, breakWords, ruleAbove = false, reserve = false, spaceBelow = false, width, group = false, inline = false, contained = false, minHeightPx, data, onSubmit, onKeyDown, children },
  ref,
) {
  const Tag = as;
  const classes = [
    // A list keeps no bullet and no browser margin: it is a stack, not a typeset list.
    as === 'ul' ? 'm-0 list-none p-0' : '',
    inlineCentered ? 'inline-flex self-center' : inline ? 'inline-flex' : direction === 'block' ? '' : 'flex',
    direction === 'column' ? 'flex-col' : '',
    wrap ? 'flex-wrap' : '',
    align !== undefined ? ALIGN[align] : '',
    justify !== undefined ? JUSTIFY[justify] : '',
    gap !== undefined ? GAP[gap] : '',
    gapX !== undefined ? GAP_X[gapX] : '',
    gapY !== undefined ? GAP_Y[gapY] : '',
    grow ? 'min-w-0 flex-1' : '',
    pushEnd ? 'ml-auto' : '',
    inset ? 'px-3 py-2' : '',
    noShrink ? 'shrink-0' : '',
    shrinkable ? 'min-w-0' : '',
    growBasis ? 'min-w-0 flex-1 basis-48' : '',
    reveal ? 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100' : '',
    textXs ? 'text-xs' : '',
    textSm ? 'text-sm' : '',
    muted ? 'text-muted' : '',
    srOnly ? 'sr-only' : '',
    breakWords === 'words' ? 'break-words' : breakWords === 'all' ? 'break-all' : '',
    ruleAbove ? 'border-t border-border pt-2' : '',
    reserve ? 'min-h-16' : '',
    spaceBelow ? 'mb-4' : '',
    width !== undefined ? WIDTH[width] : '',
    contained ? 'w-0 min-w-full' : '',
    group ? 'group' : '',
  ]
    .filter((c) => c !== '')
    .join(' ');
  return (
    <Tag
      ref={ref as React.Ref<never>}
      {...(label !== undefined ? { 'aria-label': label } : {})}
      {...(role !== undefined ? { role } : {})}
      {...(id !== undefined ? { id } : {})}
      {...(testId !== undefined ? { 'data-testid': testId } : {})}
      {...(live ? { 'aria-live': 'polite' as const } : {})}
      {...(status !== undefined ? { 'data-status': status } : {})}
      {...(hidden ? { hidden: true } : {})}
      {...(minHeightPx !== undefined ? { style: { minHeight: `${minHeightPx}px` } } : {})}
      {...data}
      {...(onSubmit !== undefined ? { onSubmit } : {})}
      {...(onKeyDown !== undefined ? { onKeyDown } : {})}
      {...(classes !== '' ? { className: classes } : {})}
    >
      {children}
    </Tag>
  );
});
