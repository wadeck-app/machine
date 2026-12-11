import React from 'react';

/**
 * @fork
 * @upstream Heading
 * @lacks a heading of a block that does not wrap the block: Section (level 3 and hint since dsl-ui 487) is a region that holds its content, with its own space-y-6 spacing and a medium-weight heading and a text title only; here the heading sits as one child of a stack the page already lays out (gap-2), is semibold, and may be given a node
 * @considered Section, PageSection, Text
 */

// The title of a block of the Requests page (an h3) and, when given, the one line that says what the block is for.
export function BlockTitle({ title, hint }: { title: React.ReactNode; hint?: string }) {
  const heading = <h3 className="text-base font-semibold text-content">{title}</h3>;
  if (hint === undefined) {
    return heading;
  }
  return (
    <div>
      {heading}
      <p className="text-sm text-muted">{hint}</p>
    </div>
  );
}
