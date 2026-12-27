import { describe, expect, it } from 'vitest';
import { createKeyHolder, type HolderClock } from './keyHolder.js';

// A manual clock: time moves only when the test says so, and timers fire in order.
function manualClock(): HolderClock & { advance(ms: number): void; pending(): number } {
  let t = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = next++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) {
          break;
        }
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

class FakeKey {
  locked = false;
  lock(): void {
    this.locked = true;
  }
  isLocked(): boolean {
    return this.locked;
  }
}

const setup = (custom: number[] = []) => {
  const clock = manualClock();
  const holder = createKeyHolder<FakeKey>({ clock, customMinutes: () => custom });
  return { clock, holder };
};

describe('the same timing as the page holder (adminKeyHolder)', () => {
  it('holds the key for the chosen duration (5 min default) and locks it at the end', () => {
    const { clock, holder } = setup();
    const key = new FakeKey();
    expect(holder.hold(key)).toBe(true);
    expect(holder.current()).toBe(key);
    expect(holder.snapshot()).toMatchObject({ unlocked: true, keep: '5', expiresAt: 1_000_000 + 300_000 });
    clock.advance(299_999);
    expect(holder.current()).toBe(key);
    clock.advance(1);
    expect(holder.current()).toBeNull();
    expect(key.locked).toBe(true);
    expect(holder.snapshot()).toMatchObject({ unlocked: false, expiresAt: null });
  });

  it('a signature (touch) restarts the idle timeout', () => {
    const { clock, holder } = setup();
    holder.hold(new FakeKey());
    clock.advance(200_000);
    holder.touch();
    clock.advance(200_000);
    expect(holder.current()).not.toBeNull();
    clock.advance(100_000);
    expect(holder.current()).toBeNull();
  });

  it('"ask" keeps nothing: hold returns false and the key is locked here', () => {
    const { holder } = setup();
    holder.setKeep('ask');
    const key = new FakeKey();
    expect(holder.hold(key)).toBe(false);
    expect(key.locked).toBe(true);
    expect(holder.current()).toBeNull();
  });

  it('Lock now locks at once and counts as a lock from outside (epoch)', () => {
    const { holder } = setup();
    const key = new FakeKey();
    holder.hold(key);
    const before = holder.epoch();
    holder.lock();
    expect(key.locked).toBe(true);
    expect(holder.current()).toBeNull();
    expect(holder.epoch()).toBe(before + 1);
  });

  it('an unlock that was still deriving when a lock happened is dropped (since)', () => {
    const { holder } = setup();
    const since = holder.epoch();
    holder.lock();
    const late = new FakeKey();
    expect(holder.hold(late, { since })).toBe(false);
    expect(late.locked).toBe(true);
    expect(holder.current()).toBeNull();
  });

  it('a new key replaces and locks the previous one', () => {
    const { holder } = setup();
    const a = new FakeKey();
    const b = new FakeKey();
    holder.hold(a);
    holder.hold(b);
    expect(a.locked).toBe(true);
    expect(holder.current()).toBe(b);
  });

  it('a key locked behind the holder back is seen as locked', () => {
    const { holder } = setup();
    const key = new FakeKey();
    holder.hold(key);
    key.lock();
    expect(holder.current()).toBeNull();
    expect(holder.snapshot().unlocked).toBe(false);
  });

  it('setKeep on a held key applies from now; "ask" never locks it and a signature no longer pushes its expiry', () => {
    const { clock, holder } = setup();
    holder.hold(new FakeKey());
    holder.setKeep('1');
    expect(holder.snapshot().expiresAt).toBe(1_000_000 + 60_000);
    holder.setKeep('ask');
    const at = holder.snapshot().expiresAt;
    clock.advance(10_000);
    holder.touch();
    expect(holder.snapshot().expiresAt).toBe(at);
    expect(holder.current()).not.toBeNull();
  });

  it('extend pushes the lock time once, never beyond the longest choice from now; bad durations are loud', () => {
    const { clock, holder } = setup();
    holder.hold(new FakeKey());
    holder.extend(5 * 60_000);
    expect(holder.snapshot().expiresAt).toBe(1_000_000 + 600_000);
    holder.extend(10 * 3_600_000);
    expect(holder.snapshot().expiresAt).toBe(1_000_000 + 3_600_000);
    clock.advance(3_600_000);
    expect(holder.current()).toBeNull();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => holder.extend(bad)).toThrow(/positive finite/);
  });

  it('extend does nothing while locked', () => {
    const { holder } = setup();
    holder.extend(60_000);
    expect(holder.snapshot().unlocked).toBe(false);
  });
});

describe('user-defined durations', () => {
  it('a custom duration is a valid keep choice and holds for that long', () => {
    const { clock, holder } = setup([45]);
    holder.setKeep('45');
    holder.hold(new FakeKey());
    expect(holder.snapshot()).toMatchObject({ keep: '45', expiresAt: 1_000_000 + 2_700_000 });
    clock.advance(2_700_000);
    expect(holder.current()).toBeNull();
  });

  it('an unknown choice is refused loudly and the keep stays', () => {
    const { holder } = setup([]);
    expect(() => holder.setKeep('45')).toThrow(/45.*not one of the choices/);
    expect(holder.keepChoice()).toBe('5');
  });

  it('Extend is bounded by the longest choice INCLUDING the custom ones', () => {
    const { holder } = setup([120]);
    holder.setKeep('120');
    holder.hold(new FakeKey());
    holder.extend(10 * 3_600_000);
    expect(holder.snapshot().expiresAt).toBe(1_000_000 + 7_200_000);
  });

  it('removing the custom duration in use while held: the held key keeps its own window, the next unlock falls back loudly', () => {
    const custom = [45];
    const clock = manualClock();
    const holder = createKeyHolder<FakeKey>({ clock, customMinutes: () => custom });
    holder.setKeep('45');
    holder.hold(new FakeKey());
    custom.length = 0;
    expect(holder.keepChoice()).toBe('45');
    expect(() => holder.hold(new FakeKey())).toThrow(/45.*not one of the choices/);
  });
});

describe('listeners', () => {
  it('are told on hold, lock and setKeep; unsubscribe works', () => {
    const { holder } = setup();
    let n = 0;
    const off = holder.subscribe(() => n++);
    holder.hold(new FakeKey());
    holder.lock();
    holder.setKeep('1');
    expect(n).toBe(3);
    off();
    holder.setKeep('5');
    expect(n).toBe(3);
  });
});

describe('reset (the page holder uses the shared one)', () => {
  it('locks the key, goes back to 5 minutes and forgets every listener', () => {
    const { holder } = setup();
    const key = new FakeKey();
    holder.hold(key);
    holder.setKeep('60');
    let n = 0;
    holder.subscribe(() => n++);
    holder.reset();
    expect(key.locked).toBe(true);
    expect(holder.current()).toBeNull();
    expect(holder.keepChoice()).toBe('5');
    expect(holder.snapshot()).toEqual({ unlocked: false, expiresAt: null, keep: '5' });
    const told = n;
    holder.hold(new FakeKey());
    expect(n).toBe(told);
  });
});
