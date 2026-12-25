import { accessSync, constants, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fsutil.js';
import { ExternalAppliersError, externalAppliersFile, readApplierJson, validateApplierDocument, validateApplierTool, type ExternalApplierEntry } from './externalAppliers.js';
import { noApplierReason } from './logService.js';
import { FileAppliedStore, FileDecidedStore } from './logStores.js';

// The owner's edits of <configDir>/log-appliers.json (`machine distribute applier ...`) and the reads that tell what is missing. Every check goes through
// externalAppliers.ts (the loader of the daemon): one validation. Contract: .claude/specs/2026-12-25_ordered-log/tool-applier-contract.md section 5.

export interface AddApplierOptions {
  topic: string;
  command: string;
  args: string[];
  timeoutSeconds?: number;
}

const ADD_FIX = (topic: string): string => `machine distribute applier add --topic ${topic} --exec <absolute path of the executable>`;

/** Registers one topic. Refuses (nothing written) a topic that has an applier, a file that is not valid, or an applier the daemon would refuse at start. */
export function addApplier(configDir: string, o: AddApplierOptions): ExternalApplierEntry {
  const file = externalAppliersFile(configDir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(file, () => {
    const existing = readApplierJson(file);
    const doc = (existing === undefined ? { v: 1, appliers: {} } : structuredClone(existing)) as { appliers: Record<string, unknown> };
    const { settings, appliers } = validateApplierDocument(file, doc);
    if (Object.hasOwn(appliers, o.topic)) {
      throw new ExternalAppliersError(`the topic "${o.topic}" already has an applier in ${file}. Fix: machine distribute applier remove --topic ${o.topic}, then add it again`);
    }
    const tool = { command: o.command, ...(o.args.length > 0 ? { args: o.args } : {}), ...(o.timeoutSeconds === undefined ? {} : { timeoutMs: o.timeoutSeconds * 1000 }) };
    const entry = validateApplierTool(file, o.topic, tool, settings);
    doc.appliers[o.topic] = tool;
    writeFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
    return entry;
  });
}

/** Removes one topic. An unknown topic is an error that lists the registered ones. */
export function removeApplier(configDir: string, topic: string): void {
  const file = externalAppliersFile(configDir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  withFileLock(file, () => {
    const existing = readApplierJson(file);
    const doc = (existing === undefined ? { v: 1, appliers: {} } : structuredClone(existing)) as { appliers: Record<string, unknown> };
    const { appliers } = validateApplierDocument(file, doc);
    if (!Object.hasOwn(appliers, topic)) throw unknownTopic(file, topic, Object.keys(appliers));
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete doc.appliers[topic];
    writeFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
  });
}

function unknownTopic(file: string, topic: string, known: string[]): ExternalAppliersError {
  return new ExternalAppliersError(`no applier is registered for the topic "${topic}" in ${file} (registered: ${known.length === 0 ? 'none' : known.join(', ')}). Fix: ${ADD_FIX(topic)}`);
}

export type ApplierCheck = { topic: string; ok: true; command: string } | { topic: string; ok: false; cause: string; fix: string };

/** One result per topic (all of them, or the one asked for). Runs nothing: it looks at the file, the path and the permission. A file that is not valid, or an unknown topic, throws. */
export function checkAppliers(configDir: string, only?: string): ApplierCheck[] {
  const file = externalAppliersFile(configDir);
  const raw = readApplierJson(file);
  const { settings, appliers } = validateApplierDocument(file, raw === undefined ? { v: 1, appliers: {} } : raw);
  if (only !== undefined && !Object.hasOwn(appliers, only)) throw unknownTopic(file, only, Object.keys(appliers));
  const out: ApplierCheck[] = [];
  for (const [topic, tool] of Object.entries(appliers)) {
    if (only !== undefined && topic !== only) continue;
    const redo = `machine distribute applier remove --topic ${topic}, then ${ADD_FIX(topic)}`;
    let entry: ExternalApplierEntry;
    try {
      entry = validateApplierTool(file, topic, tool, settings);
    } catch (e) {
      if (!(e instanceof ExternalAppliersError)) throw e;
      out.push({ topic, ok: false, cause: e.why, fix: redo });
      continue;
    }
    try {
      accessSync(entry.command, constants.X_OK);
    } catch {
      out.push({ topic, ok: false, cause: `${entry.command} is not executable by this user`, fix: `make it executable (chmod +x ${entry.command}), then run \`machine distribute applier check --topic ${topic}\` again` });
      continue;
    }
    out.push({ topic, ok: true, command: entry.command });
  }
  return out;
}

export const undeliveredCause = (topic: string, count: number): string => `${count} decided commands of topic ${topic} were NOT applied here: no applier (they are not replayed once one is added)`;
export const undeliveredFix = (topic: string): string => `machine distribute applier add --topic ${topic} --exec <path>`;

/**
 * The topics with decided commands recorded as failed here for lack of an applier, and how many (the retained results only: `log.resultHistory` bounds them),
 * minus the topics that have an applier in log-appliers.json now. Sorted by topic.
 */
export async function undeliveredTopics(configDir: string): Promise<Array<{ topic: string; count: number }>> {
  const file = externalAppliersFile(configDir);
  const raw = readApplierJson(file);
  const { appliers } = validateApplierDocument(file, raw === undefined ? { v: 1, appliers: {} } : raw);
  const decided = new FileDecidedStore(configDir);
  const counts = new Map<string, number>();
  for (const outcome of Object.values(new FileAppliedStore(configDir).read().results)) {
    if (outcome.state !== 'failed') continue;
    const topic = String((await decided.get(outcome.index))?.value.command['topic']);
    if (outcome.reason !== noApplierReason(topic) || Object.hasOwn(appliers, topic)) continue;
    counts.set(topic, (counts.get(topic) ?? 0) + 1);
  }
  return [...counts.entries()].map(([topic, count]) => ({ topic, count })).sort((a, b) => a.topic.localeCompare(b.topic));
}
