import React from 'react';

/**
 * @fork
 * @upstream SectionHeading
 * @lacks a level-3 heading of a block inside a card-less page section, with an optional one-line hint under it; Section draws an h2 with its own spacing and PageSection an h2 of another size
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
