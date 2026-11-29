import React from 'react';
import { Info } from 'lucide-react';
import { IconButton } from '@wadeck-app/dsl-ui';

export interface InfoTipProps {
	/** Accessible name of the button, e.g. "About: Storage". */
	label: string;
	/** The explanation: the accessible description of the button and the content of the card. */
	text: string;
}

/**
 * @dsl-view-candidate status: incubating
 *
 * A small "i" button with an explanation. Built on IconButton and its tooltip card: drawn on hover and on keyboard focus,
 * closed with Escape, the text is the accessible description of the button. Focusable, named by `label`.
 */
export function InfoTip({ label, text }: InfoTipProps) {
	return <IconButton icon={<Info size={14} aria-hidden="true" />} aria-label={label} size="icon-xs" tooltip={text} />;
}
