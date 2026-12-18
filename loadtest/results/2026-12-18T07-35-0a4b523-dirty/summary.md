# Load test, 2026-12-18 07:37 UTC

- Commit: 0a4b523 + uncommitted changes
- CPU: Intel(R) Core(TM) Ultra 9 285H
- Node: v24.21.0
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server, k6 on the same machine. **Profiled run: the profiler slows the server, so these numbers are not quotable.**
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 800 | 3200 | 94138 | 784.5 | 1.2 | 2.8 | 23.8 | 340.5 | 2.0 | 5.0 | 50.0 | 805 | 0 | 0 | 1 | 2634 | yes |
