import React from 'react';
import { Check, ChevronDown, ChevronUp, ListChecks, Lock, Pencil, Trash2, TriangleAlert, Unlock, X } from 'lucide-react';

/**
 * @fork
 * @upstream Icon
 * @lacks a decorative icon by name that a React component can put in an IconButton, a ButtonAction icon or a menu item; dsl-ui only resolves icon names written in YAML (Section, Badge) and exports no component for them
 * @considered IconButton, ButtonAction, Badge, Section
 */

// A decorative icon: always aria-hidden (the button or the item that holds it carries the name). The vocabulary is the icons this module uses;
// add a name here when a component needs another one, and ask dsl-owner for the dsl-ui `Icon` this stands for.

export type GlyphName = 'check' | 'x' | 'pencil' | 'trash' | 'chevron-down' | 'chevron-up' | 'lock' | 'unlock' | 'triangle-alert' | 'list-checks';

export interface GlyphProps {
  name: GlyphName;
  /** `px14` is the 14 px of the icon inside an IconButton; the others are 12, 14 and 16 px boxes. */
  size: 'px14' | 'xs' | 'sm' | 'md';
  /** Keeps its room and is not seen (a column of checks that lines up). */
  invisible?: boolean;
}

// Full class names: Tailwind reads the source text.
// @formatter:off
const ICONS = { 'check': Check, 'x': X, 'pencil': Pencil, 'trash': Trash2, 'chevron-down': ChevronDown, 'chevron-up': ChevronUp, 'lock': Lock, 'unlock': Unlock, 'triangle-alert': TriangleAlert, 'list-checks': ListChecks } satisfies Record<GlyphName, unknown>;
const BOX: Record<Exclude<GlyphProps['size'], 'px14'>, string> = { xs: 'h-3 w-3', sm: 'h-3.5 w-3.5', md: 'h-4 w-4' };
// @formatter:on

export function Glyph({ name, size, invisible = false }: GlyphProps) {
  const Icon = ICONS[name];
  if (size === 'px14') {
    return <Icon size={14} aria-hidden="true" />;
  }
  return <Icon className={invisible ? `${BOX[size]} invisible` : BOX[size]} aria-hidden="true" />;
}
