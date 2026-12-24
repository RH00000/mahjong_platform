# Load test, 2026-12-24 20:05 UTC

- Commit: d169ccf + uncommitted changes
- CPU: Intel(R) Core(TM) Ultra 9 285H
- Node: v24.21.0
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server, k6 on the same machine
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 800 | 3200 | 93520 | 779.3 | 1.2 | 2.2 | 30.3 | 337.2 | 2.0 | 4.0 | 62.0 | 808 | 0 | 0 | 0 | 2113 | yes |
