import { describe, expect, it } from 'vitest';
import type { InputDeclaration } from '@wadeck-app/machine-core';
import { stdinNotice } from './stdinNotice.js';
import { wordCount } from '../testTooltip.js';

// What every surface that can sign an Allow says about the stdin the caller declared (stdin-input.md, "Visible before the click").
const decl = (over: Partial<InputDeclaration> = {}): InputDeclaration => ({ format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'], ...over }) as InputDeclaration;

describe('stdinNotice', () => {
  it('the compact tip (the table cell) is 12 words at most and names the format, the size and who asked', () => {
    const narrow = stdinNotice(decl({ maxBytes: 4096, chars: ['letters'] })).compactTip;
    const broad = stdinNotice(decl({ maxBytes: 65536 })).compactTip;
    expect(narrow).toBe('Caller asked for json on stdin, up to 4 KiB.');
    expect(broad).toBe('Caller asked for json on stdin, up to 64 KiB, broad.');
    expect(wordCount(narrow)).toBeLessThanOrEqual(12);
    expect(wordCount(broad)).toBeLessThanOrEqual(12);
  });

  it('names the format and the size, and says it is asked by the caller', () => {
    const n = stdinNotice(decl({ maxBytes: 16384 }));
    expect(n.label).toBe('Accepts stdin: json, up to 16 KiB');
    expect(n.tip).toContain('The command may receive this kind of data on its input; it is part of what you allow');
    expect(n.tip).toContain('asked by the caller, not decided by you');
    expect(n.tip).toContain('letters+digits+space+json');
  });

  it('a size that is not a whole KiB is shown in bytes', () => {
    expect(stdinNotice(decl({ maxBytes: 1000 })).label).toBe('Accepts stdin: json, up to 1000 bytes');
  });

  it('a narrow declaration (small, plain families) is not broad', () => {
    expect(stdinNotice(decl({ maxBytes: 16384 })).broad).toBe(false);
  });

  it('broad: utf8-text, punct, or a maximum above 16 KiB; the label and the tip say why', () => {
    const big = stdinNotice(decl());
    expect(big.broad).toBe(true);
    expect(big.label).toBe('Accepts stdin: json, up to 64 KiB (broad)');
    expect(big.tip).toMatch(/Broad: .*larger than 16 KiB/);
    const text = stdinNotice(decl({ format: 'text', maxBytes: 4096, chars: ['utf8-text'] as never }));
    expect(text.broad).toBe(true);
    expect(text.tip).toMatch(/Broad: .*any text/);
    const punct = stdinNotice(decl({ format: 'text', maxBytes: 4096, chars: ['letters', 'punct'] as never }));
    expect(punct.broad).toBe(true);
    expect(punct.tip).toMatch(/Broad: .*punctuation/);
  });
});
