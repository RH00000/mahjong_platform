# Load test, 2026-12-18 07:32 UTC

- Commit: 0a4b523 + uncommitted changes
- CPU: Intel(R) Core(TM) Ultra 9 285H
- Node: v24.21.0
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server, k6 on the same machine
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 25 | 100 | 2969 | 24.7 | 2.5 | 3.9 | 4.9 | 9.4 | 3.0 | 6.0 | 7.0 | 26 | 0 | 0 | 0 | 0 | yes |
| 50 | 200 | 5934 | 49.5 | 2.4 | 3.5 | 4.4 | 24.6 | 3.0 | 5.0 | 7.0 | 50 | 0 | 0 | 0 | 0 | yes |
| 100 | 400 | 11897 | 99.1 | 2.1 | 3.2 | 3.8 | 27.2 | 3.0 | 5.0 | 6.0 | 101 | 0 | 0 | 0 | 0 | yes |
| 200 | 800 | 23765 | 198.0 | 1.8 | 2.8 | 3.7 | 33.6 | 2.0 | 4.0 | 6.0 | 201 | 0 | 0 | 0 | 376 | yes |
| 400 | 1600 | 47470 | 395.6 | 1.5 | 2.5 | 4.1 | 62.1 | 2.0 | 4.0 | 7.0 | 405 | 0 | 0 | 0 | 722 | yes |
| 800 | 3200 | 94650 | 788.8 | 1.1 | 2.0 | 7.4 | 161.2 | 1.0 | 3.0 | 25.0 | 806 | 0 | 0 | 2 | 1963 | yes |
