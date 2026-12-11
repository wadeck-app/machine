/** The variant a dsl-ui Badge, Notice, Banner or NoticeRow is drawn with (dsl-ui 508 `data-variant`), read from the element holding the text or its nearest carrier. Null when none carries it. */
export const variantOf = (el: Element): string | null => el.closest('[data-variant]')?.getAttribute('data-variant') ?? null;

/** The tone (`solid` or `subtle`) of a dsl-ui Badge (`data-tone`). */
export const toneOf = (el: Element): string | null => el.closest('[data-tone]')?.getAttribute('data-tone') ?? null;
