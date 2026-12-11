import React from 'react';
import { Icon } from '@wadeck-app/dsl-ui';

/**
 * @fork
 * @upstream none
 * @lacks an icon that keeps its room and is not seen (visibility hidden): the check column of a menu where only the chosen item shows its mark, so the labels stay aligned; Icon has no such prop
 * @considered Icon, ContextMenu
 */

export interface InvisibleIconProps {
  /** The icon name, the same list as `Icon` (an unknown name is reported by `Icon` and draws nothing). */
  name: string;
  /** Default `sm`, like `Icon`. */
  size?: 'xs' | 'sm' | 'md';
}

/**
 * The icon of dsl-ui in a wrapper that hides it and keeps its box. Decorative like the icon it holds (no label), never focusable.
 *
 * @dsl-view-candidate status: incubating (used by one project only; no story or docs page yet; not proposed)
 * @registryCategory atomic
 * @registryTags icon placeholder spacer alignment
 */
export function InvisibleIcon({ name, size = 'sm' }: InvisibleIconProps) {
  return (
    <span className="invisible inline-flex">
      <Icon name={name} size={size} />
    </span>
  );
}
