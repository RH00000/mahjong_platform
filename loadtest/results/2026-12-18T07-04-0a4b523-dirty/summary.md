# Load test, 2026-12-18 07:12 UTC

- Commit: 0a4b523 + uncommitted changes
- CPU: Intel(R) Core(TM) Ultra 9 285H
- Node: v24.21.0
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server, k6 on the same machine
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 25 | 100 | 2976 | 24.8 | 2.6 | 3.9 | 4.8 | 7.6 | 4.0 | 6.0 | 7.0 | 26 | 0 | 0 | 0 | yes |
| 50 | 200 | 5951 | 49.6 | 2.2 | 3.5 | 4.4 | 14.6 | 3.0 | 5.0 | 7.0 | 50 | 0 | 0 | 0 | yes |
| 100 | 400 | 11882 | 99.0 | 1.8 | 2.9 | 3.8 | 20.7 | 2.0 | 4.0 | 6.0 | 100 | 0 | 0 | 0 | yes |
| 200 | 800 | 8128 | 67.7 | 2.0 | 3.3 | 4.3 | 25.3 | 3.0 | 5.0 | 7.0 | 69 | 0 | 337 | 0 | no |
