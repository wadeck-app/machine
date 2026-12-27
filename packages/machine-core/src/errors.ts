// Text of anything that was thrown: the message of an Error, the string form of the rest. The one helper of the repo for it (rule ts/no-err-message-direct).
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
