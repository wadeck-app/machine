import type { ErrorBody, RouteAnswer } from './routeContracts.js';

// `POST /admin-action-failed` on mock data (the dev-only scenarios): what the module backend (`adminActionFailed.ts`) answers when the daemon wrote the audit line. The mock checks the
// same shape as the backend (a bounded report, no field outside the list, `via` never sent by the page) so a page that sends something else fails in the scenarios too, and
// writes nothing (there is no audit log in a scenario). BROWSER-SAFE: no import of another package, no Node API.

const FIELDS = ['action', 'stage', 'reason', 'message', 'target', 'shell', 'command'];
const STAGES = ['derive', 'sign', 'send', 'apply', 'unknown'];
const REASON = /^[a-z][a-z0-9-]{0,63}$/;
const RULE = 'expected {"action", "stage", "reason", "message"} and optionally "target", "shell" and "command", nothing else (the module sets "via" itself)';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const refuse = (error: string): RouteAnswer<never> => ({ status: 400, body: { status: 400, kind: 'bad_request', error, message: error } as ErrorBody });

/** The answer of the module for the report of a failed admin action. */
export function adminActionFailedAnswer(body: unknown): { status: number; body: unknown } {
  if (!isObject(body)) {
    return refuse(`an admin-action-failed report must be an object: ${RULE}`);
  }
  const report = body;
  const extra = Object.keys(report).find((k) => !FIELDS.includes(k));
  if (extra !== undefined) {
    return refuse(`"${extra}" is not a field of an admin-action-failed report: ${RULE}`);
  }
  if (typeof report['action'] !== 'string' || !STAGES.includes(String(report['stage'])) || typeof report['reason'] !== 'string' || !REASON.test(report['reason']) || typeof report['message'] !== 'string' || report['message'].trim() === '') {
    return refuse(`the report is incomplete or malformed: ${RULE}`);
  }
  return { status: 200, body: { ok: true } };
}
