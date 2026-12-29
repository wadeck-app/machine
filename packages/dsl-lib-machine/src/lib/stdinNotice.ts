import type { InputDeclaration } from '@wadeck-app/machine-core';
import { describeFields } from '@wadeck-app/machine-core/src/inputFields.js';
import { describeInput } from '@wadeck-app/machine-webcrypto';

// What the owner reads, on every surface that can sign an Allow, about the stdin the CALLER declared (stdin-input.md, "Visible before the click"): a payload is data
// fed to the command, and the entry that is signed accepts it.

/** Above this maximum a declaration is broad. */
export const BROAD_MAX_BYTES = 16 * 1024;

export interface StdinNotice {
  /** The badge text. */
  label: string;
  /** The badge text of a narrow table cell. */
  compactLabel: string;
  /** The tip of a table cell: 12 words at most, who asked and what (the full tip is in the Details of the row). */
  compactTip: string;
  /** One sentence on what it means, then the declaration in full and, when broad, why. */
  tip: string;
  /** The declaration in full, one line (format, characters, maximum, broad), for the open row of the Requests table. */
  detail: string;
  /** A stronger warning: any text or punctuation is accepted, or a large maximum. */
  broad: boolean;
}

const sizeText = (bytes: number): string => (bytes % 1024 === 0 ? `${bytes / 1024} KiB` : `${bytes} bytes`);

export function stdinNotice(decl: InputDeclaration): StdinNotice {
  const reasons: string[] = [];
  if (decl.chars.includes('utf8-text')) {
    reasons.push('it accepts any text (utf8-text)');
  }
  if (decl.chars.includes('punct')) {
    reasons.push('it accepts punctuation');
  }
  if (decl.maxBytes > BROAD_MAX_BYTES) {
    reasons.push('the maximum is larger than 16 KiB');
  }
  const broad = reasons.length > 0;
  const listed = decl.fields === undefined ? '' : ', listed fields only';
  const fieldList = decl.fields === undefined ? '' : `, only the fields: ${describeFields(decl.fields)}`;
  const tip = [
    'The command may receive this kind of data on its input; it is part of what you allow. This was asked by the caller, not decided by you.',
    `Declared: ${describeInput(decl)}.`,
    ...(broad ? [`Broad: ${reasons.join(' and ')}.`] : []),
  ].join(' ');
  return { label: `Accepts stdin: ${decl.format}, up to ${sizeText(decl.maxBytes)}${listed}${broad ? ' (broad)' : ''}`, compactLabel: `stdin: ${decl.format} ${sizeText(decl.maxBytes)}${broad ? ' (broad)' : ''}`, detail: `${decl.format}, ${decl.chars.join('+')}, up to ${sizeText(decl.maxBytes)}${broad ? ' (broad)' : ''}${fieldList}; asked by the caller.`, compactTip: `Caller asked for ${decl.format} on stdin, up to ${sizeText(decl.maxBytes)}${broad ? ', broad' : ''}.`, tip, broad };
}
