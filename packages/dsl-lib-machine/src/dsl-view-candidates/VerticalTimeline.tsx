import React from 'react';
import { Check, Circle } from 'lucide-react';
import { devWarnOnce } from './devWarn.js';
import { InfoTip } from './InfoTip.js';

export type TimelineStatus = 'done' | 'current' | 'todo';

export interface TimelineStep {
	/** Unique within the timeline. */
	id: string;
	title: string;
	status: TimelineStatus;
	/** One line under the title. */
	description?: string;
	/** Text of the "i" tooltip. A step without it has no "i" button. */
	info?: string;
}

export interface VerticalTimelineProps {
	steps: ReadonlyArray<TimelineStep>;
	/** Accessible name of the list. Default "Steps". */
	ariaLabel?: string;
	/** The written status of each state (the status is never conveyed by colour alone). Default "Done", "Current", "To do". */
	statusLabels?: Partial<Record<TimelineStatus, string>>;
	/** Accessible name of the "i" button of a step, from its title. Default `About: <title>`. */
	infoLabel?: (title: string) => string;
}

const DEFAULT_STATUS_LABEL: Record<TimelineStatus, string> = { done: 'Done', current: 'Current', todo: 'To do' };

// Semantic tokens of the dsl-ui theme only (no palette class, no `dark:` variant). The marker border of a step still to do is
// `muted`, not `border`: the border token is a hairline (1.25:1 on the page), a marker must reach 3:1.
// @formatter:off
const MARKER_BASE = 'relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2';
const MARKER_CLASS: Record<TimelineStatus, string> = {
	done: 'border-success bg-success text-on-solid',
	current: 'border-primary bg-surface text-primary',
	todo: 'border-muted bg-surface text-muted',
};
const STATUS_TEXT_CLASS: Record<TimelineStatus, string> = {
	done: 'text-success-text',
	current: 'text-primary',
	todo: 'text-muted',
};
// @formatter:on
const LIST = 'relative flex flex-col gap-0';
const ITEM = 'relative flex gap-3 pb-6 last:pb-0';
const CONNECTOR = 'absolute left-3 top-6 -ml-px h-full w-0.5 bg-border';
const CONNECTOR_DONE = 'absolute left-3 top-6 -ml-px h-full w-0.5 bg-success';
const TITLE = 'flex items-center gap-1 text-sm font-medium text-content';
const DESCRIPTION = 'break-words text-xs text-content';

function isStatus(value: unknown): value is TimelineStatus {
	return value === 'done' || value === 'current' || value === 'todo';
}

/**
 * @dsl-view-candidate status: incubating
 * @registryCategory atomic
 * @registryTags timeline steps progress
 *
 * A vertical list of steps, each todo, current or done, with an optional description and an optional "i" tooltip. The status is
 * written next to the marker, the current step carries `aria-current="step"`. Odd input degrades with one dev warning: an empty
 * or non-array list renders nothing, an unknown status is shown as "todo", a repeated id is kept (keyed by position).
 */
export function VerticalTimeline({ steps, ariaLabel = 'Steps', statusLabels, infoLabel }: VerticalTimelineProps) {
	if (!Array.isArray(steps) || steps.length === 0) {
		devWarnOnce('VerticalTimeline: no step given. Pass a non-empty "steps" list (id, title, status).');
		return null;
	}
	const labels = { ...DEFAULT_STATUS_LABEL, ...statusLabels };
	const seen = new Set<string>();
	return (
		<ol aria-label={ariaLabel} className={LIST}>
			{steps.map((step, index) => {
				if (seen.has(step.id)) {
					devWarnOnce(`VerticalTimeline: duplicate step id "${step.id}". Give every step its own id.`);
				}
				seen.add(step.id);
				const status: TimelineStatus = isStatus(step.status) ? step.status : 'todo';
				if (status !== step.status) {
					devWarnOnce(`VerticalTimeline: step "${step.id}" has status "${String(step.status)}". Use one of: done, current, todo.`);
				}
				return (
					<li
						key={`${step.id}#${index}`}
						data-status={status}
						aria-current={status === 'current' ? 'step' : undefined}
						className={ITEM}
					>
						{index < steps.length - 1 && <span aria-hidden="true" data-part="connector" className={status === 'done' ? CONNECTOR_DONE : CONNECTOR} />}
						<span aria-hidden="true" data-part="marker" className={`${MARKER_BASE} ${MARKER_CLASS[status]}`}>
							{status === 'done' ? <Check size={14} strokeWidth={3} /> : status === 'current' ? <Circle size={8} className="fill-current" /> : null}
						</span>
						<div className="flex min-w-0 flex-col">
							<span className={TITLE}>
								{step.title}
								{step.info !== undefined && <InfoTip label={infoLabel ? infoLabel(step.title) : `About: ${step.title}`} text={step.info} />}
							</span>
							<span data-part="status" className={`text-xs ${STATUS_TEXT_CLASS[status]}`}>{labels[status]}</span>
							{step.description !== undefined && <span className={DESCRIPTION}>{step.description}</span>}
						</div>
					</li>
				);
			})}
		</ol>
	);
}
