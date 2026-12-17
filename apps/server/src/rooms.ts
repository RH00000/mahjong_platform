/** Phase 4: finds rooms by code (to join) and by session token (to resume). */
import { randomInt } from 'node:crypto';
import { DEFAULT_TIMINGS, Room, type Timings } from './room.js';

/** No 0/O or 1/I: codes get read aloud. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 5;

export class RoomManager {
  private rooms = new Map<string, Room>();
  private byToken = new Map<string, Room>();

  constructor(
    private readonly timings: Timings = DEFAULT_TIMINGS,
    /** Tests pass fixed seeds; otherwise each room gets a random one. */
    private readonly newSeed?: () => string,
  ) {}

  create(): Room {
    let code: string;
    do code = Array.from({ length: CODE_LEN }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    while (this.rooms.has(code));
    const room = new Room(code, this.timings, {
      onJoin: (token, r) => this.byToken.set(token, r),
      onClose: (r) => {
        this.rooms.delete(r.code);
        for (const t of r.tokens) this.byToken.delete(t);
      },
    }, this.newSeed?.());
    this.rooms.set(code, room);
    return room;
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
