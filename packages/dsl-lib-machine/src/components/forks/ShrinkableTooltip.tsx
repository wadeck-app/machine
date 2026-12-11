import React from 'react';
import { Tooltip } from '@wadeck-app/dsl-ui';
import { devWarn } from './devWarn.js';

/**
 * @fork
 * @upstream none
 * @lacks a Tooltip whose anchor can shrink under its content so that the cut text inside it gets its ellipsis; the dsl-ui Tooltip takes a className for it and a business component may not pass one
 * @considered Tooltip, Text
 */

// A Tooltip around a text that is cut with an ellipsis: the anchor shrinks (min-w-0) instead of pushing its row wider.
// The text is the child (a run of text with truncate); the full text is the tooltip. The classes are chosen by typed props, never passed in.

export interface ShrinkableTooltipProps {
  /** The whole text, shown by the card. Empty or not a text: it is reported and the child is drawn alone. */
  content: string;
  maxWidth?: 'sm' | 'md';
  /** The anchor takes at most 22 rem (a heading that also holds other words around it). */
  capped?: boolean;
  /** False: the child is not given the description of the tooltip (it holds a text that says the same). Default true. */
  describe?: boolean;
  children: React.ReactElement;
}

/**
 * Tooltip around a truncated child: the anchor can shrink so the ellipsis shows, and the full text is in the card (keyboard focus opens it, as in Tooltip).
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed; the better upstream shape may be a `shrinkable` prop of Tooltip rather than a new component)
 * @registryCategory disposition
 * @registryTags tooltip truncate ellipsis shrink
 */
export function ShrinkableTooltip({ content, maxWidth = 'md', capped = false, describe = true, children }: ShrinkableTooltipProps) {
  if (typeof content !== 'string' || content === '') {
    devWarn('[ShrinkableTooltip] content is required: pass the whole text the card shows. The child is drawn without a tooltip.');
    return children;
  }
  return (
    <Tooltip content={content} maxWidth={maxWidth} describe={describe} className={capped ? 'min-w-0 max-w-[22rem]' : 'min-w-0'}>
      {children}
    </Tooltip>
  );
}
