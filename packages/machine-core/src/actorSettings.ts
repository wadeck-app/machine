import { isRecord } from './isRecord.js';

// The LOCAL, unsigned settings of actor delivery (<configDir>/actor-settings.json): they bound a child and a queue, they never add a right. Pure: the caller reads the file.

export interface ActorSettings {
  /** Deliveries of one message that may end without "done" before the queue blocks. */
  maxAttempts: number;
  /** Longest time from the delivery line to "done", and from the close of stdin to the exit of the child. */
  deadlineMs: number;
  /** Longest line read from the child. */
  maxLineBytes: number;
  /** After the exit of the child, how long to wait for its pipes. */
  exitGraceMs: number;
  /** How long an idle child keeps its stdin open. */
  keepAliveMs: number;
}

export const DEFAULT_ACTOR_SETTINGS: ActorSettings = { maxAttempts: 3, deadlineMs: 600_000, maxLineBytes: 65_536, exitGraceMs: 5000, keepAliveMs: 0 };

const MAX_MS = 2_147_483_647;
const KEYS = Object.keys(DEFAULT_ACTOR_SETTINGS) as (keyof ActorSettings)[];

function read(raw: Record<string, unknown>, at: string, extra: readonly string[]): Partial<ActorSettings> {
  const out: Partial<ActorSettings> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (extra.includes(key)) {
      continue;
    }
    if (!(KEYS as string[]).includes(key)) {
      throw new Error(`unknown field "${at}${key}" (known: ${KEYS.join(', ')})`);
    }
    const min = key === 'keepAliveMs' ? 0 : 1;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_MS) {
      throw new Error(`"${at}${key}" must be a whole number from ${min} to ${MAX_MS}`);
    }
    out[key as keyof ActorSettings] = value;
  }
  return out;
}

/** `raw`: the parsed file, undefined when there is none. Returns the settings of one actor. Throws on any unknown or invalid field. */
export function parseActorSettings(raw: unknown): (actor: string) => ActorSettings {
  if (raw === undefined) {
    return () => DEFAULT_ACTOR_SETTINGS;
  }
  if (!isRecord(raw)) {
    throw new Error('the file must be a JSON object');
  }
  const common = read(raw, '', ['actors']);
  const actors = raw['actors'] ?? {};
  if (!isRecord(actors)) {
    throw new Error('"actors" must be a JSON object: actor name to settings');
  }
  const own = new Map(
    Object.entries(actors).map(([name, value]) => {
      if (!isRecord(value)) {
        throw new Error(`"actors.${name}" must be a JSON object`);
      }
      return [name, read(value, `actors.${name}.`, [])] as const;
    }),
  );
  return (actor) => ({ ...DEFAULT_ACTOR_SETTINGS, ...common, ...own.get(actor) });
}
