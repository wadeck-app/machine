# Lessons learned (machine)

### macOS daemon under launchd cannot open outbound LAN connections until node is allowed in Local Network

**Problem:** A request held on mac-m2 never reached the admin; the Mac audit log had `notice-undelivered ... timeout: the connection did not answer within 10000 ms` (3 attempts), yet `machine requests mac-m2` from the admin still listed it and peers could always reach the Mac.
**Fix:** System Settings > Privacy & Security > Local Network: allow `node` (and `orchestrator` if listed). No daemon restart was needed (notice delivered in the same second afterwards, 2026-12-01).
**Context:** macOS privacy blocks LAN access of a non-Apple binary started in the background (launchd job in `gui/<uid>`); no prompt is shown for a background daemon, and ssh sessions are exempt, so the same node connects fine over ssh. Only OUTBOUND connections fail (EHOSTUNREACH in 1-3 ms), inbound works. A full PATH in the job changes nothing (`connect()` does not use PATH). The audit line of `notice-undelivered` names each address and its error (commit a09dc3d).

### Tell a per-program block from a network problem with the same probe in three launch contexts

**Problem:** A connection failure on one machine looks like a network, firewall or PATH problem and costs hours.
**Fix:** Run the same plain TCP-connect probe (a node script, no Python on this machine, target the peer port such as 47921) three ways: node over ssh, node as a launchd job (`launchctl bootstrap gui/<uid>`), and an Apple tool (`nc`, `curl`) under the same job. Node ssh OK + node launchd EHOSTUNREACH + Apple tool launchd OK = a per-program privacy block, not the network.
**Context:** Measured on mac-m2 (macOS 26.5.2, node 24.11.1 via nvm): ssh 4-6 ms, launchd node EHOSTUNREACH, launchd nc/curl connected; after allowing node: launchd node connected (midgard2 5 ms, thinkcentre 76 ms). The same probe also separates a PATH problem (a full PATH in the job did not help).
