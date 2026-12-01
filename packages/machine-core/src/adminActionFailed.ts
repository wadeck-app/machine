import type { Json } from './canonical.js';
import { SHELLS } from './policy.js';
import { isUuid } from './reference.js';
import { printable } from './requests.js';

// A FAILED admin action leaves a line in the audit log of the machine where the admin acts (decision 125, threat-model.md "Failed admin actions"). The refusal happens
// where the document is derived or signed (the browser, the CLI), before any daemon route: without this line nothing tells which request, which command, which
// machine, when. Pure: validation of a report, the audit entry, and its one line of text. Never a passphrase, a key, a signature or a signed payload: the report has
// no field that could hold one, and an unknown field is refused.

export const ADMIN_ACTIONS = ['allow', 'allow-edit', 'unallow', 'revoke', 'rename', 'alias-set', 'alias-remove', 'alias', 'approve', 'notice-recipients', 'distribute', 'sign-policy', 'delivery-retry'] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];
/** derive: the document could not be built (refused text, base not signed); sign: unlock or signature; send: posted to the daemon or to a machine, not stored; apply: refused when installed or applied; unknown: the CLI could not tell. */
export const ADMIN_STAGES = ['derive', 'sign', 'send', 'apply', 'unknown'] as const;
export type AdminStage = (typeof ADMIN_STAGES)[number];
/** Who saw the failure: the page and the CLI report it; the daemon records a delivery that a machine did not store. */
export const ADMIN_VIAS = ['page', 'cli', 'daemon'] as const;
export type AdminVia = (typeof ADMIN_VIAS)[number];

export const ADMIN_FAILURE_MAX_COMMAND = 2048;
export const ADMIN_FAILURE_MAX_MESSAGE = 1000;
const MAX_NAME = 100;
/** What a report may carry before it is refused as abusive: past it the text is not cut, the report is refused. */
const MAX_RAW_TEXT = 20_000;
/** Actions that name a command (`allow`, `allow-edit`, `unallow`): the only ones that accept `command` and `shell`. */
const COMMAND_ACTIONS: readonly AdminAction[] = ['allow', 'allow-edit', 'unallow'];
const REASON = /^[a-z][a-z0-9-]{0,63}$/;
const FIELDS = ['action', 'via', 'stage', 'reason', 'message', 'target', 'shell', 'command'];

export interface AdminActionFailedReport {
  action: AdminAction;
  via: AdminVia;
  stage: AdminStage;
  reason: string;
  message: string;
  target?: { uuid?: string; name?: string };
  shell?: string;
  command?: string;
}

export type ParsedReport = { ok: true; value: AdminActionFailedReport } | { ok: false; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const RULE = `expected {"action", "via", "stage", "reason", "message"} and optionally "target" ({"uuid", "name"}), "shell" and "command" (allow and unallow only), nothing else`;

/** A report as a page, the CLI or the daemon sends it: strict (no unknown field), bounded, and `via` limited to the origins the caller may claim. */
export function parseAdminActionFailed(raw: unknown, options: { via: readonly AdminVia[] }): ParsedReport {
  if (!isObject(raw)) {
    return { ok: false, message: `an admin-action-failed report must be an object: ${RULE}` };
  }
  const extra = Object.keys(raw).find((k) => !FIELDS.includes(k));
  if (extra !== undefined) {
    return { ok: false, message: `"${extra}" is not a field of an admin-action-failed report: ${RULE}` };
  }
  const { action, via, stage, reason, message, target, shell, command } = raw;
  if (!oneOf(ADMIN_ACTIONS, action)) {
    return { ok: false, message: `"action" ${JSON.stringify(action)} is not a known admin action: use one of ${ADMIN_ACTIONS.join(', ')}` };
  }
  if (!oneOf(ADMIN_VIAS, via) || !options.via.includes(via)) {
    return { ok: false, message: `"via" ${JSON.stringify(via)} is not accepted here: use ${options.via.join(' or ')}` };
  }
  if (!oneOf(ADMIN_STAGES, stage)) {
    return { ok: false, message: `"stage" ${JSON.stringify(stage)} is not a step: use one of ${ADMIN_STAGES.join(', ')}` };
  }
  if (typeof reason !== 'string' || !REASON.test(reason)) {
    return { ok: false, message: '"reason" must be a short code (lowercase letters, digits and dashes, at most 64 characters), for example "not-signable"' };
  }
  if (typeof message !== 'string' || message.trim() === '') {
    return { ok: false, message: '"message" must be the plain text of the refusal, as shown to the admin' };
  }
  if (message.length > MAX_RAW_TEXT) {
    return { ok: false, message: `"message" is too long (${message.length} characters): send at most ${ADMIN_FAILURE_MAX_MESSAGE}` };
  }
  const out: AdminActionFailedReport = { action, via, stage, reason, message };
  if (target !== undefined) {
    if (!isObject(target) || Object.keys(target).some((k) => k !== 'uuid' && k !== 'name')) {
      return { ok: false, message: '"target" must be {"uuid": <uuid>, "name": <name>} (both optional), nothing else' };
    }
    const t: { uuid?: string; name?: string } = {};
    if (target['uuid'] !== undefined) {
      if (typeof target['uuid'] !== 'string' || !isUuid(target['uuid'])) {
        return { ok: false, message: '"target.uuid" must be the uuid of the machine the action was about' };
      }
      t.uuid = target['uuid'].toLowerCase();
    }
    if (target['name'] !== undefined) {
      if (typeof target['name'] !== 'string' || target['name'].length > MAX_RAW_TEXT) {
        return { ok: false, message: '"target.name" must be the name of the machine the action was about (text)' };
      }
      t.name = printable(target['name'], MAX_NAME);
    }
    out.target = t;
  }
  if (command !== undefined || shell !== undefined) {
    if (!COMMAND_ACTIONS.includes(action)) {
      return { ok: false, message: `"command" and "shell" belong to the actions ${COMMAND_ACTIONS.join(' and ')}, not to "${action}"` };
    }
  }
  if (shell !== undefined) {
    if (!oneOf(SHELLS, shell)) {
      return { ok: false, message: `"shell" must be one of ${SHELLS.join(', ')}` };
    }
    out.shell = shell;
  }
  if (command !== undefined) {
    if (typeof command !== 'string' || command.length > MAX_RAW_TEXT) {
      return { ok: false, message: `"command" is too long or not text: send at most ${ADMIN_FAILURE_MAX_COMMAND} characters` };
    }
    out.command = command;
  }
  return { ok: true, value: out };
}

/**
 * The audit entry of a report. The page's own word is labelled (`reported: true`): the daemon did not see that failure, so it cannot be mistaken for a fact the daemon
 * observed. Texts are printable ASCII and bounded (a control or bidi character becomes `?`), like the `command` of a held request.
 */
export function adminActionFailedEntry(report: AdminActionFailedReport, ts: string, extra: { droppedBefore?: number } = {}): Record<string, Json> {
  return {
    ts,
    event: 'admin-action-failed',
    action: report.action,
    via: report.via,
    ...(report.via === 'page' ? { reported: true } : {}),
    stage: report.stage,
    reason: report.reason,
    message: printable(report.message.replace(/\s+/g, ' ').trim(), ADMIN_FAILURE_MAX_MESSAGE),
    ...(report.target?.uuid !== undefined ? { target: report.target.uuid } : {}),
    ...(report.target?.name !== undefined ? { targetName: printable(report.target.name, MAX_NAME) } : {}),
    ...(report.shell !== undefined ? { shell: report.shell } : {}),
    ...(report.command !== undefined ? { command: printable(report.command, ADMIN_FAILURE_MAX_COMMAND) } : {}),
    ...(extra.droppedBefore !== undefined && extra.droppedBefore > 0 ? { droppedBefore: extra.droppedBefore } : {}),
  };
}

const LABELS: Record<AdminAction, string> = {
  allow: 'Allow',
  'allow-edit': 'Change an allowed entry',
  unallow: 'Remove an allowed entry',
  revoke: 'Revoke',
  rename: 'Rename',
  'alias-set': 'Set an alias',
  'alias-remove': 'Remove an alias',
  alias: 'Network aliases',
  approve: 'Approve',
  'notice-recipients': 'Notice recipients',
  distribute: 'Distribute',
  'sign-policy': 'Sign a policy',
  'delivery-retry': 'Retry delivery',
};

/** The words of an action: `Allow`, `Revoke`... (an unknown action, from an edited line, is shown escaped). */
export function adminActionLabel(action: unknown): string {
  return oneOf(ADMIN_ACTIONS, action) ? LABELS[action] : (typeof action === 'string' && action.length > 0 ? printable(action, 40) : 'Admin action');
}

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 ? printable(v, max) : undefined);

/** `Allow on mac-m2 failed at derive: sh "git <name>": <cause> [not-signable] (reported by the page)`: the one line of the activity views, from a line of the log (possibly edited by hand). */
export function describeAdminActionFailed(entry: Record<string, unknown>): string {
  const action = entry['action'];
  const label = adminActionLabel(action);
  const targetName = text(entry['targetName'], MAX_NAME);
  const stage = text(entry['stage'], 16) ?? 'unknown';
  const shell = text(entry['shell'], 16);
  const command = text(entry['command'], ADMIN_FAILURE_MAX_COMMAND);
  const message = text(entry['message'], ADMIN_FAILURE_MAX_MESSAGE) ?? 'no message was recorded';
  const reason = text(entry['reason'], 64);
  const via = entry['via'];
  const origin = via === 'page' ? ' (reported by the page)' : via === 'cli' ? ' (cli)' : '';
  const what = command === undefined ? '' : `${shell === undefined ? '' : `${shell} `}"${command}": `;
  return `${label}${targetName === undefined ? '' : ` on ${targetName}`} failed at ${stage}: ${what}${message}${reason === undefined ? '' : ` [${reason}]`}${origin}`;
}
