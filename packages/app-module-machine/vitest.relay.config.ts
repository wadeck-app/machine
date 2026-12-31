import { defineConfig } from 'vitest/config';

// The module backend against the REAL relay of the poc-node repository: `npm run test:relay` (never part of `npm test`).
// Needs MACHINE_TEST_RELAY_MODULE; without it the file fails loudly.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // Local runs use 2 workers: the machine is the user's working desktop (user rule 2026-12-31). CI is not capped.
    maxWorkers: process.env.CI ? undefined : 2,
    include: ['src/**/*.relaytest.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
