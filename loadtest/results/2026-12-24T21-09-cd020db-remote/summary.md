# Load test, 2026-12-24 21:19 UTC

- Commit: cd020db
- Server: https://xmahjong.duckdns.org, 2 CPUs (AMD EPYC 7551 32-Core Processor), 952 MB of memory, image cd020db544c1545bd92541163e810389299d33d5
- k6 on another machine: Intel(R) Core(TM) Ultra 9 285H, over a home internet connection (it's in the client times, not the server's)
- k6.exe v2.4.0
- Each step: 120 s, think time 500-1500 ms, a fresh server
- Bar: server p99 ≤ 100 ms, 0 errors, 0 dropped sockets

Server = queued → all 4 views sent (GET /stats). Client RTT = k6 send → next state, turn moves only. Times in ms.

CPU = busy, average. Steal = CPU time the host gave to other VMs, average. Memory free (caches included) and swap used are the worst moment, in MB.

| tables | players | moves | moves/s | server p50 | p95 | p99 | max | client RTT p50 | p95 | p99 | hands | errors | dropped | stale | retries | CPU | steal | memory free | swap | pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 25 | 100 | 2789 | 23.2 | 0.7 | 1.7 | 4.0 | 68.5 | 35.0 | 52.0 | 91.0 | 26 | 0 | 0 | 0 | 0 | 4% | 6% | 545 | 107 | yes |
| 50 | 200 | 5481 | 45.7 | 0.6 | 1.7 | 4.1 | 96.3 | 35.0 | 61.6 | 159.3 | 50 | 0 | 0 | 1 | 0 | 5% | 5% | 533 | 118 | yes |
| 100 | 400 | 11037 | 92.0 | 0.6 | 3.8 | 10.0 | 109.6 | 35.0 | 74.8 | 113.0 | 100 | 0 | 0 | 1 | 0 | 9% | 9% | 497 | 113 | yes |
| 200 | 800 | 20752 | 172.9 | 0.6 | 10.0 | 106.5 | 399.1 | 35.0 | 189.0 | 606.0 | 202 | 0 | 0 | 8 | 0 | 14% | 15% | 455 | 111 | no |
