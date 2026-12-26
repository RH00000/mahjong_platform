/**
 * Phase 11: structured logs, one JSON object per line, so the host's log viewer can filter on fields (room, ip, limit).
 * In a terminal (not production) they're pretty-printed instead. Silent under vitest; tests that check logs pass their own.
 */
import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** Where errors go besides the log: Sentry, when SENTRY_DSN is set (main.ts). */
export type Report = (err: Error, fields: Record<string, unknown>) => void;

const ERROR = 50;

/** An ioredis error carries the whole command: a room's seat tokens and seed. Only its name is logged, and the reasons behind a failed transaction. */
const errFields = (e: unknown): unknown => {
  if (!(e instanceof Error)) return e;
  const { command, previousErrors, ...rest } = pino.stdSerializers.err(e) as unknown as Record<string, unknown> & { command?: { name?: string }; previousErrors?: Error[] };
  return { ...rest, ...(command && { command: command.name }), ...(previousErrors && { previousErrors: previousErrors.map((x) => x.message) }) };
};

/** Every line at `error` or `fatal` is also handed to `report`, with the Error it carries (or one made from its message). */
export const makeLogger = (level: string, report?: Report, dest?: DestinationStream): Logger => {
  const pretty = !dest && process.stdout.isTTY && process.env.NODE_ENV !== 'production';
  const opts = {
    level,
    serializers: { err: errFields },
    ...(pretty ? { transport: { target: 'pino-pretty' } } : {}),
    hooks: {
      logMethod(this: Logger, args: Parameters<Logger['info']>, method: Logger['info'], lvl: number) {
        if (report && lvl >= ERROR) {
          const [first, msg] = args as unknown[];
          const fields = first instanceof Error ? {} : typeof first === 'object' && first ? (first as Record<string, unknown>) : {};
          const err = first instanceof Error ? first : fields.err instanceof Error ? fields.err : new Error(String(typeof first === 'string' ? first : msg));
          const { err: _, ...rest } = fields;
          report(err, rest);
        }
        return method.apply(this, args);
      },
    },
  };
  return dest ? pino(opts, dest) : pino(opts);
};

export const log: Logger = makeLogger(process.env.VITEST ? 'silent' : (process.env.LOG_LEVEL ?? 'info'));
