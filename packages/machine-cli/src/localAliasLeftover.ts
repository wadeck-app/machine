import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUuid, machineNameProblem } from '@wadeck-app/machine-core';

// Local aliases (`machine alias set|rm|list`, stored in <configDir>/state.json) were removed (2026-11-29, user: "local aliases came out of your head, not my
// request"). Only the admin-signed network aliases remain (decision 116). A state.json written by an older build is never deleted and never used: it is named,
// once per command run, with the way to make each alias a network alias. Nothing writes this file any more.

export interface LocalAliasLeftover {
  file: string;
  /** The valid entries, sorted by alias. */
  aliases: Array<{ alias: string; uuid: string }>;
  /** Present when the file, or an entry of it, cannot be read: what is wrong. */
  unreadable?: string;
}

/** The file of the old build, or undefined when there is no file or no alias in it. Never throws, never writes. */
export function readLocalAliasLeftover(configDir: string): LocalAliasLeftover | undefined {
  const file = join(configDir, 'state.json');
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    return { file, aliases: [], unreadable: `cannot be read (${(e as Error).message})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { file, aliases: [], unreadable: 'is not valid JSON' };
  }
  const record = raw as { v?: unknown; aliases?: unknown } | null;
  if (typeof record !== 'object' || record === null || Array.isArray(record) || record.v !== 1 || typeof record.aliases !== 'object' || record.aliases === null || Array.isArray(record.aliases)) {
    return { file, aliases: [], unreadable: 'has an unexpected shape (expected { "v": 1, "aliases": { "<alias>": "<uuid>" } })' };
  }
  const aliases: Array<{ alias: string; uuid: string }> = [];
  const invalid: string[] = [];
  for (const [alias, uuid] of Object.entries(record.aliases)) {
    if (machineNameProblem(alias) !== undefined || typeof uuid !== 'string' || !isUuid(uuid)) {
      invalid.push(JSON.stringify(alias));
    } else {
      aliases.push({ alias, uuid });
    }
  }
  if (aliases.length === 0 && invalid.length === 0) {
    return undefined;
  }
  aliases.sort((a, b) => (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0));
  return { file, aliases, ...(invalid.length > 0 ? { unreadable: `has entries that are not a valid alias and machine UUID: ${invalid.join(', ')}` } : {}) };
}

const SHOWN = 10;

/** The `[warn]` text, ending with a newline: the file, each alias with the command that makes it a network alias, how to remove the leftover. */
export function localAliasLeftoverWarning(leftover: LocalAliasLeftover): string {
  const lines = [`[warn] local aliases were removed: ${leftover.file} was written by an older build and is ignored (nothing reads it, nothing deletes it).`];
  if (leftover.unreadable !== undefined) {
    lines.push(`  The file ${leftover.unreadable}; it only ever held local aliases.`);
  }
  if (leftover.aliases.length > 0) {
    lines.push('  To keep an alias for every machine, make it a network alias, on the admin machine (it asks y/N and the admin passphrase):');
    for (const { alias, uuid } of leftover.aliases.slice(0, SHOWN)) lines.push(`    machine admin alias set ${alias} ${uuid}`);
    if (leftover.aliases.length > SHOWN) {
      lines.push(`    ... and ${leftover.aliases.length - SHOWN} more`);
    }
  }
  lines.push(`  To stop this warning, delete the file once you no longer need it: ${leftover.file} (nothing else is stored there).`);
  return `${lines.join('\n')}\n`;
}

/** At most one warning: called once per command run. */
export function warnLocalAliasLeftover(configDir: string, stderr: (text: string) => void): void {
  const leftover = readLocalAliasLeftover(configDir);
  if (leftover !== undefined) {
    stderr(localAliasLeftoverWarning(leftover));
  }
}
