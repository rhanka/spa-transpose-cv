import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

/**
 * Daily cap on muse model calls.
 *
 * The muse seat shares its Meta subscription quota with the owner's agent
 * fleet, so cv bounds how many muse calls it makes per UTC day. Every upstream
 * dispatch counts as one call (each retry on another candidate included), and a
 * call is counted before it is sent, so a failed call still counts.
 *
 * With a usage directory the counter is persisted (atomic temp file + rename,
 * 0600 file in a 0700 directory) so an api restart does not reset the day. An
 * unreadable or corrupt counter fails closed (treated as already at the cap):
 * - corrupt contents are rewritten as a capped count for today (best effort),
 *   so the next UTC day starts at 0;
 * - an unreadable counter (permissions, not a file) stays capped for as long
 *   as it stays unreadable: there is no safe count to resume from;
 * - a failed counter write caps the rest of the day in this process. After a
 *   restart on the same day with the location still unwritable, muse can be
 *   listed again, but its first call is refused before any upstream request
 *   and muse is hidden again. The api runs a single replica, so an in-process
 * serialized chain is enough to avoid lost increments.
 */

export const MUSE_USAGE_FILE = 'muse-daily-calls.json';

export class MuseDailyCapReachedError extends Error {
  readonly code = 'muse_daily_cap_reached';

  constructor(readonly cap: number) {
    super(`muse daily call cap reached (${cap} calls per UTC day)`);
    this.name = 'MuseDailyCapReachedError';
  }
}

interface DayCount {
  readonly day: string;
  readonly count: number;
}

export interface MuseDailyCapOptions {
  readonly cap: number;
  /** Persist the counter here; in memory only when absent. */
  readonly usageDir?: string;
  /** Clock seam for tests. */
  readonly now?: () => Date;
}

const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

const isDayCount = (value: unknown): value is DayCount => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(record.day) &&
    typeof record.count === 'number' &&
    Number.isInteger(record.count) &&
    record.count >= 0
  );
};

export class MuseDailyCap {
  readonly cap: number;
  private readonly usageDir: string | undefined;
  private readonly now: () => Date;
  private memory: DayCount | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private loggedCapDay: string | undefined;
  /** UTC day blocked after a counter write failure (in memory). */
  private blockedDay: string | undefined;

  constructor(options: MuseDailyCapOptions) {
    if (!Number.isInteger(options.cap) || options.cap < 0) {
      throw new Error('muse daily cap must be an integer >= 0');
    }
    this.cap = options.cap;
    this.usageDir = options.usageDir?.trim() || undefined;
    this.now = options.now ?? (() => new Date());
  }

  /** Calls already counted for the current UTC day. */
  async used(): Promise<number> {
    return this.serialize(async () => (await this.read(utcDay(this.now()))).count);
  }

  /** True when no further muse call is allowed today. */
  async isExhausted(): Promise<boolean> {
    const day = utcDay(this.now());
    const exhausted = this.cap === 0 || (await this.used()) >= this.cap;
    if (exhausted && this.loggedCapDay !== day) {
      this.loggedCapDay = day;
      logger.info({ provider: 'muse', cap: this.cap, day }, 'muse daily cap reached');
    }
    return exhausted;
  }

  /**
   * Count one call if the cap allows it. Returns false (and counts nothing)
   * when the cap is already reached.
   */
  async tryConsume(): Promise<boolean> {
    return this.serialize(async () => {
      const day = utcDay(this.now());
      const current = await this.read(day);
      if (current.count >= this.cap) return false;
      try {
        await this.write({ day, count: current.count + 1 });
      } catch (error) {
        this.blockedDay = day;
        this.logFailure(error, 'muse usage counter not writable; muse is capped for the day');
        return false;
      }
      return true;
    });
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async read(day: string): Promise<DayCount> {
    if (this.blockedDay === day) return { day, count: this.cap };
    if (!this.usageDir) {
      return this.memory?.day === day ? this.memory : { day, count: 0 };
    }
    let raw: string;
    try {
      raw = await readFile(join(this.usageDir, MUSE_USAGE_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { day, count: 0 };
      return this.failClosed(day, error, false);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return this.failClosed(day, error);
    }
    if (!isDayCount(parsed)) return this.failClosed(day, new TypeError('invalid counter shape'));
    return parsed.day === day ? parsed : { day, count: 0 };
  }

  /**
   * Cap the current day. A corrupt file is replaced by a valid capped count for
   * today (best effort), so the next UTC day reads as a previous day and starts
   * at 0 instead of staying blocked until an operator intervenes.
   */
  private async failClosed(day: string, error: unknown, rewrite = true): Promise<DayCount> {
    this.logFailure(error, 'muse usage counter unreadable; muse is capped for the day');
    const capped = { day, count: this.cap };
    if (rewrite) {
      try {
        await this.write(capped);
      } catch (writeError) {
        this.blockedDay = day;
        this.logFailure(writeError, 'muse usage counter not writable; muse is capped for the day');
      }
    } else {
      this.blockedDay = day;
    }
    return capped;
  }

  private logFailure(error: unknown, message: string): void {
    const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
    logger.warn({ provider: 'muse', errorName: record.name, errorCode: record.code }, message);
  }

  private async write(value: DayCount): Promise<void> {
    if (!this.usageDir) {
      this.memory = value;
      return;
    }
    await mkdir(this.usageDir, { recursive: true, mode: 0o700 });
    const target = join(this.usageDir, MUSE_USAGE_FILE);
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await rename(temp, target);
  }
}

let defaultCap: MuseDailyCap | undefined;

/** Process-wide cap built from `LLM_MUSE_DAILY_CALL_CAP` / `LLM_MUSE_USAGE_DIR`. */
export function getMuseDailyCap(): MuseDailyCap {
  defaultCap ??= new MuseDailyCap({
    cap: env.LLM_MUSE_DAILY_CALL_CAP,
    ...(env.LLM_MUSE_USAGE_DIR ? { usageDir: env.LLM_MUSE_USAGE_DIR } : {}),
  });
  return defaultCap;
}

/** Test seam: forget the process-wide cap. */
export function resetMuseDailyCap(): void {
  defaultCap = undefined;
}
