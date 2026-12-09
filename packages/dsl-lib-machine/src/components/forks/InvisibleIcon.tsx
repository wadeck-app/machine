import React from 'react';
import { Icon } from '@wadeck-app/dsl-ui';

/**
 * @fork
 * @upstream none
 * @lacks an icon that keeps its room and is not seen (visibility hidden): the check column of a menu where only the chosen item shows its mark, so the labels stay aligned; Icon has no such prop
 * @considered Icon, ContextMenu
 */

export interface InvisibleIconProps {
  name: string;
  size: 'xs' | 'sm' | 'md';
}

// The icon of dsl-ui in a wrapper that hides it and keeps its box. Decorative like the icon it holds (no label).
export function InvisibleIcon({ name, size }: InvisibleIconProps) {
  return (
    <span className="invisible inline-flex">
      <Icon name={name} size={size} />
    </span>
  );
}
