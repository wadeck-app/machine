import React from 'react';

/**
 * @fork
 * @upstream CardTitle
 * @lacks the level-3 title of a card header drawn at the size of a label (14 px, medium) with no margin; Card header takes a node and draws no heading, Section and PageSection draw an h2 of another size
 * @considered Card, Section, PageSection, Text
 */

// The title of a Card header on a page where the card is a step of a flow (the approval, the confirmation of a rejection): an h3 that names the step.
export function CardTitle({ title }: { title: string }) {
  return <h3 className="m-0 text-sm font-medium text-content">{title}</h3>;
}
