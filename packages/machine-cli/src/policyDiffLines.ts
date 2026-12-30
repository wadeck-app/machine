import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { entryLine } from './allowText.js';

const entriesOf = (body: PolicyBody | undefined, peer: string | undefined): PolicyEntry[] => (peer === undefined ? (body?.defaults ?? []) : (body?.peers[peer] ?? []));

/** Every difference between two bodies, as lines: all that a signature of `after` changes on a machine that holds `before`. */
export function policyDiffLines(before: PolicyBody | undefined, after: PolicyBody, nameOf: (uuid: string) => string, now: number): string[] {
  const lines: string[] = [];
  const diff = <T>(old: readonly T[], next: readonly T[], show: (item: T) => string): void => {
    const had = new Set(old.map((i) => JSON.stringify(i)));
    const has = new Set(next.map((i) => JSON.stringify(i)));
    lines.push(...old.filter((i) => !has.has(JSON.stringify(i))).map((i) => `- ${show(i)}`), ...next.filter((i) => !had.has(JSON.stringify(i))).map((i) => `+ ${show(i)}`));
  };
  diff(entriesOf(before, undefined), after.defaults, (e) => `entry (default list): ${entryLine(e, now)}`);
  for (const peer of new Set([...Object.keys(before?.peers ?? {}), ...Object.keys(after.peers)])) {
    const own = `own list for ${nameOf(peer)}`;
    if (before?.peers[peer] === undefined) {
      lines.push(`+ ${own} (it replaces the default list for that machine)`);
    }
    if (after.peers[peer] === undefined) {
      lines.push(`- ${own} (the default list applies to it again)`);
    }
    diff(entriesOf(before, peer), entriesOf(after, peer), (e) => `entry (${own}): ${entryLine(e, now)}`);
  }
  diff(before?.aliases ?? [], after.aliases ?? [], (a) => `command alias <@${a.name}> = ${a.text}`);
  diff(before?.deny ?? [], after.deny ?? [], (d) => `block ${JSON.stringify(d)}`);
  const shown = new Set(['v', 'target', 'version', 'baseVersion', 'adminKeyId', 'issuedAt', 'notBefore', 'notAfter', 'defaults', 'peers', 'aliases', 'deny']);
  const fields = (body: object): Map<string, string> => new Map(Object.entries(body).map(([key, value]) => [key, JSON.stringify(value)]));
  const old = fields(before ?? {});
  const next = fields(after);
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    if (!shown.has(key) && old.get(key) !== next.get(key)) {
      lines.push(`~ ${key}: ${old.get(key) ?? 'none'} -> ${next.get(key) ?? 'none'}`);
    }
  }
  return lines;
}
