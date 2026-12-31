import type { AdminAction, AdminStage } from '@wadeck-app/machine-core';
import type { AllowApi } from './allowFlow.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// A FAILED admin action of the page leaves ONE line in the audit log of this machine (decision 125, threat-model.md "Failed admin actions"). The refusal happens here, in the
// browser (the text the policy cannot hold, a base the pinned key did not sign, a wrong passphrase), before any daemon route: this is the ONE place that tells the daemon, so no flow
// repeats it. The report is the text of the refusal and what was asked, bounded: never a passphrase, a key, a signature or a signed document (the route refuses any other field).
// It is never silent: the dialog says the failure is recorded, or that it could not be and why.

/** What the admin asked: the action, the machine, and for an Allow the shell and the command as typed. */
export interface FailedAction {
  action: AdminAction;
  target?: { uuid?: string; name?: string };
  shell?: string;
  command?: string;
}

/** What the dialog says under the error: a muted line when recorded, a warning sentence when not. */
export type AuditNote = { recorded: true; text: string } | { recorded: false; text: string };

const MAX_COMMAND = 2048;
const MAX_MESSAGE = 1000;
/** Same shape as the reason of the report (machine-core REASON): a code a person can search for in the log. */
const REASON = /^[a-z][a-z0-9-]{0,63}$/;
/** The whole message of a deliberate Refuse in the extension window: a choice of the person, shown neutral and not recorded as a failure (MACH-338). */
export const REFUSED_LINE = 'Refused. Nothing was signed.';
/** Not an action that failed: the person closed the PIN dialog (app-core says so) or refused in the extension window. */
export const NOT_ATTEMPTED =/Sensitive action cancelled|PIN not entered|^Refused\. Nothing was signed\.$/;
const DEFAULT_REASON: Record<AdminStage, string> = { derive: 'not-signable', sign: 'sign-failed', send: 'send-failed', apply: 'refused', unknown: 'failed' };

const notes = new WeakMap<object, AuditNote>();

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The note of an error that was reported (by the flow that threw it): the dialog that shows the error shows this under it. Undefined: not reported. */
export function auditNoteOf(error: unknown): AuditNote | undefined {
  return isObject(error) ? notes.get(error) : undefined;
}

const reasonOf = (error: unknown, stage: AdminStage): string => {
  const given = isObject(error) ? (error['reason'] ?? error['kind']) : undefined;
  return typeof given === 'string' && REASON.test(given) ? given : DEFAULT_REASON[stage];
};

/**
 * Tells the daemon about a failed action. Never throws: a report that fails is a note that says so. Reported once per error object (the flow and the dialog that catches it may
 * both call). Undefined when nothing was attempted (a PIN that was not entered).
 */
export async function reportAdminFailure(api: AllowApi, what: FailedAction, error: unknown, stage: AdminStage): Promise<AuditNote | undefined> {
  const message = getErrorMessage(error);
  if (NOT_ATTEMPTED.test(message)) {
    return undefined;
  }
  const known = auditNoteOf(error);
  if (known !== undefined) {
    return known;
  }
  const body = {
    action: what.action,
    stage,
    reason: reasonOf(error, stage),
    message: message.slice(0, MAX_MESSAGE),
    ...(what.target !== undefined ? { target: what.target } : {}),
    ...(what.shell !== undefined ? { shell: what.shell } : {}),
    ...(what.command !== undefined ? { command: what.command.slice(0, MAX_COMMAND) } : {}),
  };
  let note: AuditNote;
  try {
    await api.post('/admin-action-failed', body);
    note = { recorded: true, text: 'This failure is recorded in the audit log of this machine (Activity page, or the command machine log).' };
  } catch (e) {
    note = { recorded: false, text: `Could not be recorded in the audit log: ${getErrorMessage(e)}` };
  }
  if (isObject(error)) {
    notes.set(error, note);
  }
  return note;
}

/**
 * Runs `work`; when it throws, reports the failure at the stage `work` had reached (`at`, default `derive`), then throws the SAME error. The note is then readable with
 * `auditNoteOf`. A thing that is not an Error is wrapped (nothing is lost, and a note can be attached).
 */
export async function withFailureReport<T>(api: AllowApi, what: FailedAction, work: (at: (stage: AdminStage) => void) => Promise<T>): Promise<T> {
  let stage: AdminStage = 'derive';
  try {
    return await work((s) => {
      stage = s;
    });
  } catch (raw) {
    const error = raw instanceof Error ? raw : new Error(String(raw));
    await reportAdminFailure(api, what, error, stage);
    throw error;
  }
}

/**
 * The api of a flow that tells its stage: reading the key file starts the signature (`sign`), the post of the signed documents is `send`, and a post that failed with a status
 * (the daemon answered, and refused) is `apply`. A flow that signs through this needs no stage code of its own.
 */
export function stagedApi(api: AllowApi, at: (stage: AdminStage) => void): AllowApi {
  return {
    elevate: () => api.elevate(),
    get: (path) => {
      if (path === '/admin-key') {
        at('sign');
      }
      return api.get(path);
    },
    post: async (path, body) => {
      at('send');
      try {
        return await api.post(path, body);
      } catch (e) {
        if (isObject(e) && typeof e['status'] === 'number') {
          at('apply');
        }
        throw e;
      }
    },
  };
}
