import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// User rule (2026-12-09): a hover tooltip uses the dsl-ui system (Tooltip, InfoTip, a `tooltip` prop), never the native `title` attribute of an HTML element:
// the browser card has another look, another delay, and does not open on keyboard focus. A `title` prop of a COMPONENT (a dialog, a modal, a frame, a
// collapsible, a Badge) is not an attribute of a DOM element: capitalised JSX tags are not checked here (the Badge `title` is a dsl-ui matter).
const ALLOWED: { file: string; tag: string }[] = [];

const dir = path.resolve(__dirname, '..', 'components');
const sources = fs.readdirSync(dir).filter((f) => f.endsWith('.tsx') && !/\.test\.tsx$/.test(f));

// The lowercase tags that carry a `title=` attribute: for each `title=`, the nearest tag opener before it is the element that owns it.
export function nativeTitleTags(text: string): { tag: string; line: number }[] {
  const found: { tag: string; line: number }[] = [];
  const re = /(?<![\w-])title=/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const before = text.slice(0, m.index);
    const opener = [...before.matchAll(/<([A-Za-z][\w.]*)/g)].pop();
    const tag = opener?.[1];
    if (tag !== undefined && /^[a-z]/.test(tag)) {
      found.push({ tag, line: before.split('\n').length });
    }
  }
  return found;
}

describe('no native title attribute on a DOM element', () => {
  it('the detector sees a lowercase element and ignores a component', () => {
    expect(nativeTitleTags('<span className="a" title={x}>t</span>')).toEqual([{ tag: 'span', line: 1 }]);
    expect(nativeTitleTags('<div\n  data-a="1"\n  title="x"\n/>')).toEqual([{ tag: 'div', line: 3 }]);
    expect(nativeTitleTags('<Dialog title={x}><span>t</span></Dialog>')).toEqual([]);
  });

  it('no non-test component sets title= on span, div, td, button or any other HTML element: use Tooltip or InfoTip of dsl-ui', () => {
    const offenders = sources.flatMap((f) =>
      nativeTitleTags(fs.readFileSync(path.join(dir, f), 'utf8').split('\r\n').join('\n'))
        .filter((o) => !ALLOWED.some((a) => a.file === f && a.tag === o.tag))
        .map((o) => `${f}:${o.line} <${o.tag} title=...>`));
    expect(offenders).toEqual([]);
  });
});
