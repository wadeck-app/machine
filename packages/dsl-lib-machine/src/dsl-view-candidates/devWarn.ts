/**
 * @dsl-view-candidate status: incubating
 *
 * Development-time warnings, nothing in a production build. Stand-in for dsl-ui's `reportAuthoringMistake` (not exported from
 * the package): on adoption, replace the body of these functions (or their call sites) with it.
 */

// `process` is replaced statically by every bundler (and defined by Node); the exact expression is what lets a production
// build drop the calls.
declare const process: { env: { NODE_ENV?: string } };

const warned = new Set<string>();

/** Forgets which messages `devWarnOnce` already wrote: for tests, so each one starts from a clean slate. */
export function resetDevWarnings(): void {
	warned.clear();
}

/** Writes the warning once per distinct message. Development and test builds only. */
export function devWarnOnce(message: string): void {
	if (process.env.NODE_ENV === 'production' || warned.has(message)) {
		return;
	}
	warned.add(message);
	console.warn(message);
}
