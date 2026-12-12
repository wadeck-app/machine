// A command text cut into plain text and typed placeholders, and the plain-words description of a placeholder (what a front-end shows
// in a tooltip). Pure, no I/O. Copied byte for byte into machine-webcrypto (the browser renders the text) and a test keeps the two identical.
import { parseTemplate } from './template.js';
import { checkValue, describeType, sampleValues, type Platform, type TypeSpec } from './typedParams.js';

export type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'placeholder'; text: string; label: string; spec: TypeSpec };

export interface PlaceholderDescription {
  /** What the placeholder accepts, in words. */
  accepts: string;
  /** One value the validator accepts. */
  example: string;
  /** Why any other value is refused (the whitelist of the type). */
  refusal: string;
}

/**
 * Cuts a command text into text and placeholders. A placeholder is recognised by the parser of typed entries (never by a second grammar);
 * a flag prefix (`--lines=`) stays text. Anything the parser refuses (malformed, unknown type, a redirection) stays text exactly as written,
 * so the result always joins back to the input and this function never throws.
 */
export function splitTypedText(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const push = (kind: 'text', value: string): void => {
    if (value.length === 0) {
      return;
    }
    const last = segments[segments.length - 1];
    if (last !== undefined && last.kind === kind) {
      last.text += value;
    } else {
      segments.push({ kind, text: value });
    }
  };
  const parts = text.split(' ');
  parts.forEach((part, i) => {
    push('text', i === 0 ? '' : ' ');
    const found = part.includes('<') ? placeholderOf(part) : undefined;
    if (found === undefined) {
      push('text', part);
      return;
    }
    push('text', found.prefix);
    segments.push({ kind: 'placeholder', text: part.slice(found.prefix.length), label: found.label, spec: found.spec });
  });
  return segments;
}

function placeholderOf(part: string): { prefix: string; label: string; spec: TypeSpec } | undefined {
  try {
    // 'x' stands for the program (a placeholder cannot be the first word); the `sh` shell is the least restrictive.
    const token = parseTemplate(`x ${part}`, 'sh').tokens[1];
    if (token !== undefined && token.kind === 'placeholder') {
      return { prefix: token.prefix ?? '', label: token.label, spec: token.spec };
    }
  } catch {
    // Not a complete placeholder: the caller shows the text as written.
  }
  return undefined;
}

function refusalOf(spec: TypeSpec): string {
  switch (spec.kind) {
    case 'int':
      return `Anything else is refused: only the digits 0-9 are allowed (no sign, no leading zero), from ${spec.min} to ${spec.max}.`;
    case 'duration':
      return `Anything else is refused: only digits then s, m, h or d are allowed, from ${spec.min} to ${spec.max} seconds.`;
    case 'name':
      return `Anything else is refused: only letters, digits, _ and - are allowed${spec.dot ? ' (and single inner dots)' : ''}${spec.depth > 0 ? ` (and single / between at most ${spec.depth} segments)` : ''}, no segment starting with - or a dot, at most ${spec.max} characters.`;
    case 'date':
      return 'Anything else is refused: only a real calendar date written YYYY-MM-DD, years 2000 to 2099.';
    case 'hexid':
      return `Anything else is refused: only the characters 0-9 and a-f (lower case) are allowed, exactly ${spec.n} of them.`;
    case 'uuid':
      return 'Anything else is refused: only 0-9, a-f (lower case) and - are allowed, in the canonical UUID layout.';
    case 'enum':
      return 'Anything else is refused: only a value listed here is allowed, even a partly matching one is refused.';
  }
}

/** The plain-words description of a placeholder type: what it accepts, an example the validator accepts, and why a value is refused. */
export function describePlaceholder(spec: TypeSpec, platform: Platform): PlaceholderDescription {
  const example = sampleValues(spec, platform).accepted.find((v) => checkValue(spec, v, platform).ok);
  if (example === undefined) {
    throw new Error(`no example value for the type ${spec.kind}: this is a bug of sampleValues`);
  }
  return { accepts: describeType(spec), example, refusal: refusalOf(spec) };
}
