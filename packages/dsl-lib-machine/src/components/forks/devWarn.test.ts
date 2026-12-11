import { afterEach, describe, expect, it, vi } from 'vitest';
import { devWarn } from './devWarn.js';

describe('devWarn', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('logs a message once, whatever the number of renders', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    devWarn('[Probe] once-only message: pass a name.');
    devWarn('[Probe] once-only message: pass a name.');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[Probe] once-only message: pass a name.');
  });

  it('logs two different messages', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    devWarn('[Probe] first distinct message');
    devWarn('[Probe] second distinct message');
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('prints nothing in a production build', () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('NODE_ENV', 'production');
    devWarn('[Probe] production message');
    expect(log).not.toHaveBeenCalled();
  });
});
