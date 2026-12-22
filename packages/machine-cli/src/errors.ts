// Typed errors: callers decide on the class, never on the wording of a message.

export const NOT_INITIALIZED_MESSAGE = 'this machine has no identity yet: run `machine setup <relay>` (the first machine of a network) or `machine join <relay>` (any other machine), which create it; `machine init --name <name>` creates only the identity';

export class NotInitializedError extends Error {
  constructor() {
    super(NOT_INITIALIZED_MESSAGE);
    this.name = 'NotInitializedError';
  }
}

/** The machine name cannot be derived or normalised: the message is the cause, `fix` the exact command (without it the caller names `--name`), `detail` the longer text (the command log). */
export class MachineNameError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'MachineNameError';
  }
}
