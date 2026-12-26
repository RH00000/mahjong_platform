/** Phase 4: finds rooms by code (to join) and by session token (to resume). */
import { randomInt } from 'node:crypto';
import { createHistogram } from 'node:perf_hooks';
import { DEFAULT_TIMINGS, Room, type RoomHooks, type Timings } from './room.js';
import { log as defaultLog, type Logger } from './log.js';
import type { LiveGame, Store } from './store.js';

/** No 0/O or 1/I: codes get read aloud. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 5;

export class RoomManager {
  /** Phase 7: move latency of every room, in microseconds (the histogram only keeps whole numbers). */
  readonly moveLatency = createHistogram();
  private rooms = new Map<string, Room>();
  private byToken = new Map<string, Room>();
  /** Phase 11: room code -> the IP that created it, while it's open. Rooms restored after a restart have none. */
  private owners = new Map<string, string>();
  private readonly hooks: RoomHooks;

  constructor(
    private readonly timings: Timings = DEFAULT_TIMINGS,
    /** Tests pass fixed seeds; otherwise each room gets a random one. */
    private readonly newSeed?: () => string,
    /** Phase 6: none = games live only in memory (most tests). */
    private readonly store: Store | null = null,
    readonly log: Logger = defaultLog,
  ) {
    this.hooks = {
      onJoin: (token, r) => this.byToken.set(token, r),
      onClose: (r) => {
        this.rooms.delete(r.code);
        this.owners.delete(r.code);
        for (const t of r.tokens) this.byToken.delete(t);
      },
      onMove: (ms) => this.moveLatency.record(Math.max(1, Math.round(ms * 1000))),
      log,
    };
  }

  create(owner?: string): Room {
    let code: string;
    do code = Array.from({ length: CODE_LEN }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    while (this.rooms.has(code));
    const room = new Room(code, this.timings, this.hooks, this.newSeed?.(), this.store);
    this.rooms.set(code, room);
    if (owner) this.owners.set(code, owner);
    this.log.info({ room: code, ip: owner }, 'room created');
    return room;
  }

  /** After a restart: brings back the games Redis kept. One that no longer replays (a rule changed since) is skipped and stays in Redis: it mustn't stop the others, or the server. */
  restore(games: LiveGame[]): void {
    for (const g of games) {
      const room = new Room(g.code, this.timings, this.hooks, g.seed, this.store);
      try {
        room.restore(g);
      } catch (err) {
        this.log.error({ err, room: g.code }, 'stored match not restored');
        continue;
      }
      this.rooms.set(g.code, room);
    }
  }

  /** Server shutdown: every room stops; stored games stay stored. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((r) => r.stop()));
  }

  /** Open rooms created from this IP. */
  openBy(ip: string): number {
    let n = 0;
    for (const o of this.owners.values()) if (o === ip) n++;
    return n;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  forToken(token: string): Room | undefined {
    return this.byToken.get(token);
  }

  get size(): number {
    return this.rooms.size;
  }
}
