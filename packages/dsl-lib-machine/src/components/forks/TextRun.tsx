import React from 'react';

/**
 * @fork
 * @upstream TextRun
 * @lacks what Text (dsl-ui 493: size inherit to lg, weight, wrap words, anywhere and never, data for a test id) still does not carry: a run that keeps the colour of its parent (Text always sets a tone), a truncate that does not make a block, block display, a start margin, no-shrink and shrinkable and a focusable run; the call sites with an explicit tone, size or weight, or a single child Text, and no such need use Text
 * @considered Text, Badge, Tag
 */

// An inline run of text with the size, weight, tone and break rule that Text does not have. Its content is a text or nodes
// (a Text inside): it is never interpreted as markup. The classes are chosen by typed props, never passed in.

export interface TextRunProps {
  text?: string;
  size?: 'xs' | 'sm' | 'base';
  weight?: 'medium' | 'semibold';
  tone?: 'default' | 'muted';
  /** `words` breaks a long word at the edge (the min-content of the run stays the whole word: a table column cannot go under it), `anywhere` breaks at the spaces first and a long word only when there is no other room (overflow-wrap anywhere: the min-content is one character, for a command in a table cell),`all` breaks anywhere (a path or a hash), `never` keeps one line, `truncate` cuts it with an ellipsis. */
  wrap?: 'words' | 'anywhere' | 'all' | 'never' | 'truncate';
  /** Can shrink under its content (min-w-0). */
  shrinkable?: boolean;
  /** Does not shrink in a row (shrink-0): a count next to a truncated text. */
  noShrink?: boolean;
  /** Takes the keyboard focus (tab index 0): the element a tooltip describes when it holds only text. */
  focusable?: boolean;
  /** A small space before it (a badge after a command). */
  marginStart?: boolean;
  /** Takes a line of its own (display block). */
  block?: boolean;
  testId?: string;
  /** Given by a Tooltip to its child: the element the tooltip describes. */
  'aria-describedby'?: string;
  children?: React.ReactNode;
}

// Full class names: Tailwind reads the source text.
// @formatter:off
const SIZE: Record<NonNullable<TextRunProps['size']>, string> = { xs: 'text-xs', sm: 'text-sm', base: 'text-base' };
const WEIGHT: Record<NonNullable<TextRunProps['weight']>, string> = { medium: 'font-medium', semibold: 'font-semibold' };
const WRAP: Record<NonNullable<TextRunProps['wrap']>, string> = { words: 'break-words', anywhere: '[overflow-wrap:anywhere]', all: 'break-all', never: 'whitespace-nowrap', truncate: 'min-w-0 truncate' };
// @formatter:on

export function TextRun({ text, size, weight, tone, wrap, block = false, marginStart = false, shrinkable = false, noShrink = false, focusable = false, testId, children, ...aria }: TextRunProps) {
  const classes = [
    block ? 'block' : '',
    marginStart ? 'ml-2' : '',
    shrinkable ? 'min-w-0' : '',
    noShrink ? 'shrink-0' : '',
    wrap !== undefined ? WRAP[wrap] : '',
    size !== undefined ? SIZE[size] : '',
    weight !== undefined ? WEIGHT[weight] : '',
    // A muted run says so; a run with a size or a weight and no tone reads as content, as the title it is.
    tone === 'muted' ? 'text-muted' : size !== undefined || weight !== undefined ? 'text-content' : '',
  ]
    .filter((c) => c !== '')
    .join(' ');
  return (
    <span {...(focusable ? { tabIndex: 0 } : {})} {...(aria['aria-describedby'] !== undefined ? { 'aria-describedby': aria['aria-describedby'] } : {})} {...(testId !== undefined ? { 'data-testid': testId } : {})} {...(classes !== '' ? { className: classes } : {})}>
      {text}
      {children}
    </span>
  );
}
