import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // At most 4 test workers: the machine is the user's working desktop.
    maxWorkers: 4,
    include: ['src/**/*.test.ts'],
    // Timeouts guard against a test that HANGS, never a performance limit.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
