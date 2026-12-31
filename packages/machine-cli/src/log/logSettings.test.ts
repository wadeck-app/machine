import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOG_MESSAGE_MAX_PAYLOAD_BYTES } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOG_SETTINGS, logSettingsFile, readLogSettings } from './logSettings.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-logsettings-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (fields: Record<string, number>) => {
  writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, ...fields }));
  return readLogSettings(dir);
};

describe('attachment settings', () => {
  it('keeps files 30 days and 200 MiB by default', () => {
    expect(DEFAULT_LOG_SETTINGS).toMatchObject({ attachmentKeepDays: 30, attachmentStoreMaxBytes: 209_715_200 });
  });

  it.each([
    ['attachmentKeepDays', 1, 3650],
    ['attachmentStoreMaxBytes', 0, 100 * 1024 * 1024 * 1024],
  ] as const)('%s goes from %i to %i', (key, min, max) => {
    expect(read({ [key]: min })).toMatchObject({ [key]: min });
    expect(read({ [key]: max })).toMatchObject({ [key]: max });
    expect(() => read({ [key]: max + 1 })).toThrow(new RegExp(`${key}"? must be a whole number from ${min} to ${max}`));
    expect(() => read({ [key]: min - 1 })).toThrow(new RegExp(key));
  });
});

describe('size settings of the log', () => {
  it('the defaults take 64 KiB of stdin, even when every byte is escaped in JSON', () => {
    const worst = JSON.stringify({ text: '"'.repeat(2048), stdin: '\n'.repeat(64 * 1024), actor: 'a'.repeat(64) });
    expect(Buffer.byteLength(worst)).toBeLessThanOrEqual(DEFAULT_LOG_SETTINGS.maxCommandBytes);
    expect(DEFAULT_LOG_SETTINGS.cmdMaxInputBytes).toBe(64 * 1024);
    expect(DEFAULT_LOG_SETTINGS.maxCommandBytes).toBeLessThan(LOG_MESSAGE_MAX_PAYLOAD_BYTES);
  });

  it.each(['maxCommandBytes', 'pageBytes'])('%s cannot exceed what a log message carries', (key) => {
    const max = LOG_MESSAGE_MAX_PAYLOAD_BYTES - 32 * 1024;
    expect(read({ [key]: max })).toMatchObject({ [key]: max });
    expect(() => read({ [key]: max + 1 })).toThrow(new RegExp(`${key} must be a whole number from 0 to ${max}`));
  });
});
