# sim: local network simulation (MACH-262)

N (3-8) real peer services in one process: mutual TLS, real signatures, real files per node, under `.claude/tmp/sim/` (removed on exit).

- Run: `npm run sim -w machine-cli -- [--seed N] [--only id,id] [--write]`. Exit 1 names the failed expectation. `--write` rewrites `.claude/specs/2026-11-13_machine-network/simulation-results.md`.
- Test: `npx vitest run src/sim` (harness + every scenario, seed 1).
- `simNet.ts`: `SimNet` and `SimNode`: `sleep/wake/kill`, `partition/heal`, `slow`, `lossy`, per-link `onRequest/onAnswer` hooks (drop, replay, forge), `skewSeconds`, `advance` (simulated clock), `measure`, `report`.
- Simulated: clock, asleep, partition, delay and loss (on the peer session, not raw TCP). Not in the loop: the daemon; scenarios call `node.flush()` like `machine outbox flush`.
- Add a scenario: export a `Scenario` (see `scenariosDirect.ts`), spread it in `scenario.ts`. Use `check` for expectations, return `findings` for defects seen.
- Future (daemon flush, daemon wake, carried rights document): new `scenarios*.ts`; add node capabilities in `SimNode`, never in a scenario.
