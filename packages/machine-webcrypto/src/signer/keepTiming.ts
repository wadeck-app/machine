// The "Keep unlocked for" choices of the signer, as pure data: the presets of the page key chip (decision 92) plus the durations the user adds in the
// extension popup. ONE source for the protocol list (`KEEP_CHOICES` of messages.ts), for the extension and for the page: the page holder (dsl-lib-machine
// adminKeyHolder.ts) is a thin wrapper over `createKeyHolder` and re-exports these presets (dsl-lib-machine `timingShared.test.ts` checks the imports).

export const KEEP_PRESETS = [
  { value: '1', label: '1 min', ms: 60_000 },
  { value: '5', label: '5 min', ms: 5 * 60_000 },
  { value: '15', label: '15 min', ms: 15 * 60_000 },
  { value: '30', label: '30 min', ms: 30 * 60_000 },
  { value: '60', label: '1 h', ms: 60 * 60_000 },
  { value: 'ask', label: 'Ask every time', ms: null },
] as const;

/** What a PAGE may name in `setKeepUnlocked`: the presets only (the user durations are the extension's). */
export type KeepChoice = (typeof KEEP_PRESETS)[number]['value'];

/** The PAGE default (key chip, holder reset): short, the page cannot tell how long the user wants the key open. */
export const DEFAULT_KEEP: KeepChoice = '5';

/** The EXTENSION first default: 1 h, because the passphrase is typed in a popup and retyping it every 5 min is the main friction. Stored states are never migrated: a stored '5' stays (a chosen 5 cannot be told from the old default). */
export const EXTENSION_DEFAULT_KEEP: KeepChoice = '60';

/** Bounds of a user-defined duration, in whole minutes. The maximum is explicit: no setting makes the key open-ended (4 h, 2026-12-09 recommendation, open for the owner). */
export const MIN_CUSTOM_MINUTES = 1;
export const MAX_CUSTOM_MINUTES = 240;
/** How many user durations the popup keeps (the choice list must stay readable). */
export const MAX_CUSTOM_DURATIONS = 8;

/** The choice kept by the extension: `ask`, or a whole number of minutes as text (a preset or a user duration). */
export type KeepSetting = string;

export interface KeepOption {
  value: KeepSetting;
  label: string;
  ms: number | null;
  /** True for a duration the user added. */
  custom: boolean;
}

/** `4:32`: the time left, rounded UP to the second so an unlocked key never shows 0:00. Same text as the page holder. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function labelOfMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest}`;
}

const DIGITS = /^[1-9][0-9]*$/;

export type CustomMinutesResult = { ok: true; minutes: number } | { ok: false; message: string };

/** Validates what the user typed as a duration: whole minutes, digits only, within the bounds, not already a preset. Every refusal names the rule. */
export function parseCustomMinutes(text: string): CustomMinutesResult {
  const rule = `type a whole number of minutes from ${MIN_CUSTOM_MINUTES} to ${MAX_CUSTOM_MINUTES} (digits only)`;
  if (typeof text !== 'string' || !DIGITS.test(text) || text.length > 6) {
    return { ok: false, message: `"${String(text).slice(0, 20)}" is not a duration in minutes: ${rule}` };
  }
  const minutes = Number(text);
  if (minutes < MIN_CUSTOM_MINUTES || minutes > MAX_CUSTOM_MINUTES) {
    return { ok: false, message: `${minutes} minutes is outside the allowed range: ${rule}. The maximum keeps the key from staying unlocked for hours` };
  }
  const preset = KEEP_PRESETS.find(p => p.value === text);
  if (preset !== undefined) {
    return { ok: false, message: `${minutes} minutes is already a choice (${preset.label}): pick another duration` };
  }
  return { ok: true, minutes };
}

/** The choices to show, ascending, "Ask every time" last. `custom` are minutes already validated (ignored duplicates of a preset are dropped). */
export function keepChoices(custom: readonly number[]): KeepOption[] {
  const timed: KeepOption[] = KEEP_PRESETS.filter(p => p.ms !== null).map(p => ({ value: p.value, label: p.label, ms: p.ms, custom: false }));
  for (const minutes of custom) {
    if (!timed.some(o => o.value === String(minutes))) {
      timed.push({ value: String(minutes), label: labelOfMinutes(minutes), ms: minutes * 60_000, custom: true });
    }
  }
  timed.sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0));
  return [...timed, { value: 'ask', label: 'Ask every time', ms: null, custom: false }];
}

const notAChoice = (value: unknown): Error =>
  new Error(`keep choice ${JSON.stringify(String(value)).slice(0, 30)} is not one of the choices (${keepChoices([]).map(o => o.value).join(', ')} or a duration you added): pick one in the popup`);

/** Milliseconds of a choice, null for "ask". Throws (loud) for a value that is not a choice. */
export function keepMs(value: KeepSetting, custom: readonly number[]): number | null {
  const option = keepChoices(custom).find(o => o.value === value);
  if (option === undefined) {
    throw notAChoice(value);
  }
  return option.ms;
}

/** The bound of Extend: the longest choice, user durations included. */
export function longestKeepMs(custom: readonly number[]): number {
  return Math.max(...keepChoices(custom).map(o => o.ms ?? 0));
}

export function parseKeep(value: unknown, custom: readonly number[]): { ok: true; keep: KeepSetting } | { ok: false; message: string } {
  if (typeof value !== 'string' || !keepChoices(custom).some(o => o.value === value)) {
    return { ok: false, message: notAChoice(value).message };
  }
  return { ok: true, keep: value };
}
