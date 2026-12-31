// Every rejection of the SDK. `message` is the cause, `fix` is what to do, `id` is the call to read with `result(id)` when it was submitted. Never thrown from a timer, never swallowed.

export class MachineDistributeError extends Error {
  readonly code: string;
  readonly fix: string;
  readonly id: string | undefined;

  constructor(code: string, message: string, fix: string, id?: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.fix = fix;
    this.id = id;
  }
}

const READ_RESULT = (id: string): string => `read what happened with \`await result('${id}')\` (or \`machine distribute result ${id}\`)`;

export class DaemonNotRunningError extends MachineDistributeError {
  constructor(detail: string) {
    super('daemon-not-running', `the machine daemon is not running, and the awaited call lives in it: ${detail}`, 'start it with `machine startup enable` or `orch restart-job machine`, then run the call again');
  }
}

export class DaemonTooOldError extends MachineDistributeError {
  constructor(message: string, fix = 'run `machine cli update`, then restart the daemon (`orch restart-job machine`)') {
    super('daemon-too-old', message, fix);
  }
}

export class SdkTooOldError extends MachineDistributeError {
  constructor(message: string, fix = 'update @wadeck-app/machine-distribute-client, then run the call again') {
    super('sdk-too-old', message, fix);
  }
}

/** The pre-check refused the command: nothing was submitted. */
export class NotAllowedError extends MachineDistributeError {
  constructor(message: string, fix: string) {
    super('not-allowed', message, fix);
  }
}

export class CommandTooLargeError extends MachineDistributeError {
  constructor(message: string, fix: string) {
    super('command-too-large', message, fix);
  }
}

export class InvalidCommandError extends MachineDistributeError {
  constructor(message: string, fix: string) {
    super('invalid-command', message, fix);
  }
}

export class StartingError extends MachineDistributeError {
  constructor(message: string, fix: string, id?: string) {
    super('starting', message, fix, id);
  }
}

/** No decision before the ceiling, or no quorum after every attempt. The outcome is UNKNOWN, not "not applied". */
export class NotDecidedError extends MachineDistributeError {
  constructor(id: string, cause: string, daemonFix: string) {
    super('not-decided', `the command ${id} was not decided: ${cause}. Its outcome is UNKNOWN, not "not applied": it can still be decided and applied later.`, `${READ_RESULT(id)} before anything else, and do not resubmit blindly (${daemonFix})`, id);
  }
}

export class AbortedError extends MachineDistributeError {
  constructor(id: string | undefined, phase: 'before' | 'submitting' | 'waiting') {
    if (phase === 'before') {
      super('aborted', 'aborted before the command was sent: nothing was submitted', 'run the call again when you want it', undefined);
    } else if (id === undefined) {
      super('aborted', 'aborted while the daemon was taking the command: it may have been submitted (the SDK does not know its id), and nothing is revoked', 'check the log of the machines before running the call again', undefined);
    } else {
      super('aborted', `aborted while waiting for ${id}: the command was NOT cancelled, it may still be decided and applied (nothing can be revoked from the log)`, READ_RESULT(id), id);
    }
  }
}

/** The daemon stayed unreachable longer than `reconnectGraceMs` while the call was in progress. */
export class DaemonLostError extends MachineDistributeError {
  constructor(id: string, graceMs: number, cause: string) {
    super('daemon-lost', `the daemon stayed unreachable for more than ${graceMs} ms while waiting for ${id} (${cause}). The command was submitted and the call is kept by the daemon.`, `start the daemon (\`machine startup enable\` or \`orch restart-job machine\`), then ${READ_RESULT(id)}`, id);
  }
}

/** The files of the message were refused (`attachments-need-actor`, `attachment-invalid`, `attachments-too-large`, `attachment-store-full`, `attachments-unsupported`): nothing was submitted. */
export class AttachmentError extends MachineDistributeError {}

/** A refusal of the daemon without a class of its own (precheck-failed, submit-failed, unknown-await, too-many-watchers, invalid-request, protocol-*, unknown codes). */
export class DistributeRefusedError extends MachineDistributeError {}

/** The daemon answered something that is not the protocol. */
export class BadAnswerError extends MachineDistributeError {
  constructor(command: string, detail: string, id?: string) {
    super('bad-answer', `the daemon answered ${command} with something that is not the protocol: ${detail}`, 'run `machine cli update` and restart the daemon; if it persists report the full message', id);
  }
}

/** A refusal (`ok: false`) of the daemon as the error of its class, keeping its cause and its fix. */
export function fromRefusal(r: { code: string; message: string; fix: string }, id?: string): MachineDistributeError {
  switch (r.code) {
    case 'not-allowed':
      return new NotAllowedError(r.message, r.fix);
    case 'command-too-large':
      return new CommandTooLargeError(r.message, r.fix);
    case 'invalid-command':
      return new InvalidCommandError(r.message, r.fix);
    case 'sdk-too-old':
      return new SdkTooOldError(r.message, r.fix);
    case 'daemon-too-old':
      return new DaemonTooOldError(r.message, r.fix);
    case 'starting':
      return new StartingError(r.message, r.fix, id);
    case 'attachments-need-actor':
    case 'attachment-invalid':
    case 'attachments-too-large':
    case 'attachment-store-full':
    case 'attachments-unsupported':
      return new AttachmentError(r.code, r.message, r.fix);
  }
  return new DistributeRefusedError(r.code, r.message, id === undefined ? r.fix : `${r.fix} (call ${id})`, id);
}

// Text of anything that was thrown. Restated from machine-core's getErrorMessage because this SDK is published without a dependency on machine-core.
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
