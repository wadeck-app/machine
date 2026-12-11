import { defineConfig } from 'vitest/config';

// The module backend against the REAL relay of the poc-node repository: `npm run test:relay` (never part of `npm test`).
// Needs MACHINE_TEST_RELAY_MODULE; without it the file fails loudly.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // At most 4 test workers: the machine is the user's working desktop (user order 2026-12-11, relayed by claude-owner).
    maxWorkers: 4,
    include: ['src/**/*.relaytest.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
