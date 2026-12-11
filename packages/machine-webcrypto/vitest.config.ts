import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // At most 4 test workers: the machine is the user's working desktop (user order 2026-12-11, relayed by claude-owner).
    maxWorkers: 4,
    include: ['src/**/*.test.ts'],
    // Timeouts guard against a test that HANGS, never a performance limit.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
