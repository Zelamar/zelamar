/**
 * Counting without watching (ADR-0023). The service keeps totals by day,
 * week and month, never who: each account remembers only the last day,
 * week and month it was seen, and the one `Stats` object adds up the rest.
 */
import { DurableObject } from 'cloudflare:workers';

/** One count to add to: a period (`d:`, `w:` or `m:` and its first day) and what is counted. */
export interface Tally {
  period: string;
  key: string;
  by: number;
}

const DAY_MS = 86_400_000;

/** The UTC day of `ms`, as `2026-12-07`. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The Monday (UTC) starting the week of `ms`, as `2026-12-07`. */
export function weekOf(ms: number): string {
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return dayOf(Math.floor(ms / DAY_MS) * DAY_MS - sinceMonday * DAY_MS);
}

/** The month of `ms`, as `2026-12`. */
export function monthOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/** Platforms the app reports; anything else is counted as `other`. */
const PLATFORMS = new Set(['android', 'ios', 'windows', 'macos', 'linux']);
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/u;

/** What an app says about itself when it is opened, checked. */
export interface Seen {
  platform: string;
  version: string;
}

export function parseSeen(body: Record<string, unknown> | null): Seen | null {
  const platform = body?.platform;
  const version = body?.version;
  if (typeof platform !== 'string' || typeof version !== 'string' || !VERSION.test(version)) {
    return null;
  }
  return { platform: PLATFORMS.has(platform) ? platform : 'other', version };
}

export interface DayRow {
  day: string;
  signups: number;
  /** Accounts whose app was opened that day. */
  active: number;
  /** Envelopes sent: messages, and the small signals that go with them. */
  sends: number;
  calls: number;
  /** Devices opened that day, by platform and by app version. */
  platforms: Record<string, number>;
  versions: Record<string, number>;
}

export interface Cohort {
  /** The Monday of the week these accounts signed up. */
  week: string;
  size: number;
  /**
   * How many of them were active in their first week, the next, and so on;
   * `null` for weeks before counting began.
   */
  active: (number | null)[];
}

export interface StatsReport {
  today: string;
  /** The day counting began: nothing before it was counted. */
  started: string;
  /** Accounts that exist: every sign-up, less those forgotten. */
  accounts: number;
  days: DayRow[];
  weeks: { week: string; active: number }[];
  months: { month: string; active: number }[];
  cohorts: Cohort[];
}

/**
 * Adds to the totals. Counting never gets in the way of what is counted:
 * a failure here is logged and forgotten.
 */
export async function addUp(env: Env, tallies: Tally[]): Promise<void> {
  if (tallies.length === 0) {
    return;
  }
  try {
    await env.STATS.getByName(STATS_NAME).add(tallies);
  } catch (error) {
    console.error(JSON.stringify({ event: 'stats', message: String(error) }));
  }
}

/** The one `Stats` object. */
export const STATS_NAME = 'all';

const DAYS_SHOWN = 60;
const WEEKS_SHOWN = 12;
const MONTHS_SHOWN = 12;

export class Stats extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS counters (
        period TEXT NOT NULL,
        key TEXT NOT NULL,
        value INTEGER NOT NULL,
        PRIMARY KEY (period, key)
      )
    `);
    ctx.storage.sql.exec(
      "INSERT INTO counters (period, key, value) VALUES ('meta', 'started', ?) ON CONFLICT DO NOTHING",
      Date.now(),
    );
  }

  add(tallies: Tally[]): void {
    for (const { period, key, by } of tallies) {
      this.ctx.storage.sql.exec(
        `INSERT INTO counters (period, key, value) VALUES (?, ?, ?)
         ON CONFLICT (period, key) DO UPDATE SET value = value + excluded.value`,
        period,
        key,
        by,
      );
    }
  }

  /** Sets the sign-ups by day to `days` (day → count), dropping all others. */
  resetSignups(days: Record<string, number>): void {
    this.ctx.storage.sql.exec("DELETE FROM counters WHERE key = 'signups'");
    this.add(Object.entries(days).map(([day, by]) => ({ period: `d:${day}`, key: 'signups', by })));
  }

  report(now: number): StatsReport {
    const counts = new Map<string, Map<string, number>>();
    for (const row of this.ctx.storage.sql
      .exec<{ period: string; key: string; value: number }>(
        'SELECT period, key, value FROM counters',
      )
      .toArray()) {
      const keys = counts.get(row.period) ?? new Map<string, number>();
      keys.set(row.key, row.value);
      counts.set(row.period, keys);
    }
    const count = (period: string, key: string): number => counts.get(period)?.get(key) ?? 0;
    const prefixed = (period: string, prefix: string): Record<string, number> =>
      Object.fromEntries(
        [...(counts.get(period) ?? new Map<string, number>())]
          .filter(([key, value]) => key.startsWith(prefix) && value !== 0)
          .map(([key, value]) => [key.slice(prefix.length), value]),
      );

    let accounts = 0;
    const signupsByWeek = new Map<string, number>();
    for (const [period, keys] of counts) {
      const signups = keys.get('signups') ?? 0;
      if (period.startsWith('d:') && signups !== 0) {
        accounts += signups;
        const week = weekOf(Date.parse(period.slice(2)));
        signupsByWeek.set(week, (signupsByWeek.get(week) ?? 0) + signups);
      }
    }

    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const days: DayRow[] = [];
    for (let back = DAYS_SHOWN - 1; back >= 0; back--) {
      const day = dayOf(today - back * DAY_MS);
      const period = `d:${day}`;
      days.push({
        day,
        signups: count(period, 'signups'),
        active: count(period, 'active'),
        sends: count(period, 'sends'),
        calls: count(period, 'calls'),
        platforms: prefixed(period, 'platform:'),
        versions: prefixed(period, 'version:'),
      });
    }

    const startedAt = count('meta', 'started') || now;
    const firstWeek = Date.parse(weekOf(startedAt));
    const thisWeek = Date.parse(weekOf(now));
    const weekKeys: string[] = [];
    for (let back = WEEKS_SHOWN - 1; back >= 0; back--) {
      weekKeys.push(dayOf(thisWeek - back * 7 * DAY_MS));
    }
    const weeks = weekKeys.map((week) => ({ week, active: count(`w:${week}`, 'active') }));
    const cohorts = weekKeys
      .filter((week) => (signupsByWeek.get(week) ?? 0) > 0)
      .map((week) => {
        const active: (number | null)[] = [];
        for (let at = Date.parse(week); at <= thisWeek; at += 7 * DAY_MS) {
          active.push(at < firstWeek ? null : count(`w:${dayOf(at)}`, `cohort:${week}`));
        }
        return { week, size: signupsByWeek.get(week) ?? 0, active };
      });

    const months: { month: string; active: number }[] = [];
    const date = new Date(now);
    for (let back = MONTHS_SHOWN - 1; back >= 0; back--) {
      const month = monthOf(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - back, 1));
      months.push({ month, active: count(`m:${month}`, 'active') });
    }

    return { today: dayOf(now), started: dayOf(startedAt), accounts, days, weeks, months, cohorts };
  }
}
