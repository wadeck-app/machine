/** Type guard for a JSON object (not null, not an array): the one place that narrows `unknown` to `Record<string, unknown>` without a cast. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parses a JSON text that must be an object; `what` names the text in the error. A syntax error is the `JSON.parse` one. */
export const parseJsonObject = (text: string, what: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error(`${what} is not a JSON object: expected { ... }`);
  }
  return parsed;
};
