import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { assertPolicyBody, type PolicyBody } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';

// D-LOG-14: what each OTHER machine says it allows THIS machine (topic `allow-sync`, allowView.ts of machine-core), in `<configDir>/allow-cache.json`. The sender is
// authenticated by the app-message envelope only: no signature is checked, so this is DISPLAY and PREDICTION data (the pre-check of `machine distribute`) and grants
// nothing; the apply side re-checks with its own signed policy.

/** The wire form of a view: gzip of its JSON (a list of 190 entries is 20 KiB as text, over the 16 KiB of an app message, and about 2 KiB packed). */
export const packAllowView = (view: PolicyBody): Buffer => gzipSync(JSON.stringify(view));

/** Largest view a receiver unpacks (a bomb guard; a policy body is at most a few tens of KiB). */
const MAX_UNPACKED_BYTES = 256 * 1024;

export const allowCacheFile = (configDir: string): string => join(configDir, 'allow-cache.json');

interface AllowCacheFile {
  v: 1;
  /** By sender uuid: the policy body of that machine cut down to this one. */
  views: Record<string, PolicyBody>;
}

/** The held views by sender. No file is no view; a damaged file throws, naming it (a missing view would be read as "unknown", a wrong one as a prediction). */
export function readAllowViews(configDir: string): Record<string, PolicyBody> {
  const file = allowCacheFile(configDir);
  if (!existsSync(file)) {
    return {};
  }
  let parsed: Partial<AllowCacheFile> | null;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<AllowCacheFile> | null;
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${(e as Error).message}): delete it, the other machines send their views again when the daemon of each starts or its allow list changes`);
  }
  if (typeof parsed !== 'object' || parsed === null || parsed.v !== 1 || typeof parsed.views !== 'object' || parsed.views === null || Array.isArray(parsed.views)) {
    throw new Error(`${file} is not an allow cache of this build (expected {"v":1,"views":{...}}): delete it, the other machines send their views again when the daemon of each starts or its allow list changes`);
  }
  return parsed.views;
}

/** Keeps the view that `origin` sent when its `version` is higher than the held one. Throws, naming the cause, for a payload that is not a view of `origin`. */
export function acceptAllowView(configDir: string, origin: string, payload: Uint8Array): { stored: boolean } {
  let body: unknown;
  try {
    body = JSON.parse(gunzipSync(payload, { maxOutputLength: MAX_UNPACKED_BYTES }).toString('utf8'));
  } catch (e) {
    throw new Error(`allow-sync from ${origin} is not a packed JSON view (${(e as Error).message}): the sender runs an incompatible version, update it (machine cli update)`);
  }
  try {
    assertPolicyBody(body);
  } catch (e) {
    throw new Error(`allow-sync from ${origin} is not a policy body this build reads (${(e as Error).message}): update machine on this machine and on the sender (machine cli update)`);
  }
  if (body.target !== origin) {
    throw new Error(`allow-sync names machine ${body.target} as its target but ${origin} sent it: a machine may only describe what it allows itself`);
  }
  const views = readAllowViews(configDir);
  const held = views[origin];
  if (held !== undefined && body.version <= held.version) {
    return { stored: false };
  }
  const next: AllowCacheFile = { v: 1, views: { ...views, [origin]: body } };
  writeFileAtomic(allowCacheFile(configDir), `${JSON.stringify(next)}\n`, 0o600);
  return { stored: true };
}
