import { describe, expect, it } from 'vitest';
import { expectNoRealData } from './privacyScan.testUtil.js';
import { UUID } from './seedBuilders.testUtil.js';

// A message of the core names a machine by the first eight characters of its uuid; the page replaces it by the machine name only when ONE machine has that prefix. Fixtures
// whose machines all start with 00000000 made the page show "(00000000)" for two machines at once (UX review 6, 10): each fixture machine has its own short id.

describe('the fixture machines have distinct short ids', () => {
  it('no two machines share the first eight characters of their uuid, and none is all zeros', () => {
    const shorts = Object.values(UUID).map((u) => u.slice(0, 8));
    expect(new Set(shorts).size).toBe(shorts.length);
    for (const s of shorts) expect(s).not.toBe('00000000');
  });

  it('the privacy scan accepts these made-up uuids and still refuses another one', () => {
    for (const u of Object.values(UUID)) expectNoRealData(u);
    expect(() => expectNoRealData('4f1c2d3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f')).toThrow();
  });
});
