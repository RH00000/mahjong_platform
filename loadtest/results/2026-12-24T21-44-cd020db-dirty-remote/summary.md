# Load test, 2026-12-24 21:46 UTC

- Commit: cd020db + uncommitted changes
- Server: https://xmahjong.duckdns.org, 2 CPUs (AMD EPYC 7551 32-Core Processor), 952 MB of memory, image cd020db544c1545bd92541163e810389299d33d5
- k6 on another machine: Intel(R) Core(TM) Ultra 9 285H, over a home internet connection (it's in the client times, not the server's)
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server. **Profiled run: the profiler slows the server, so these numbers are not quotable.**
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

CPU = busy, average. Steal = CPU time the host gave to other VMs, average. Memory free (caches included) and swap used are the worst moment, in MB.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | CPU | steal | memory free | swap | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 200 | 800 | 21217 | 176.8 | 0.7 | 13.0 | 105.9 | 610.8 | 36.0 | 166.0 | 538.5 | 202 | 0 | 0 | 5 | 0 | 16% | 23% | 438 | 117 | no |
