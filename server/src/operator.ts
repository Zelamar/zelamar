/**
 * The operator's doors (ADR-0023): the totals behind `STATS_KEY`, and
 * clean-ups behind `ADMIN_KEY`. A door is shut, and looks like no route at
 * all, while its key is unset.
 */
import type { AccountInfo } from './account';
import { utf8 } from './bytes';
import { sameBytes, sha256 } from './crypto';
import { failure, parseObject, readBody, type Reply } from './http';
import { dayOf, STATS_NAME, type StatsReport } from './stats';

/** Shortest key a door accepts: a random 32 bytes in base64url is 43. */
const MIN_KEY = 32;
/** Most objects one clean-up request may name. */
export const MAX_OBJECTS = 100;
const MAX_OPERATOR_BODY = 32 * 1024;
const OBJECT_ID = /^[0-9a-f]{64}$/u;

/**
 * Whether a door's key is set, and long enough to be one. A secret that was
 * never set is missing at run time, whatever the types say.
 */
export function opens(key: string | undefined): key is string {
  return key !== undefined && key.length >= MIN_KEY;
}

/** Whether `request` carries `key` as its bearer token; never while `key` is unset. */
export async function holds(request: Request, key: string | undefined): Promise<boolean> {
  if (!opens(key)) {
    return false;
  }
  const given = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
  return given !== undefined && sameBytes(await sha256(utf8(given)), await sha256(utf8(key)));
}

/** The totals, for whoever holds `STATS_KEY`. */
export async function stats(request: Request, env: Env): Promise<Reply> {
  if (!(await holds(request, env.STATS_KEY))) {
    return failure(404, 'not_found');
  }
  const report: StatsReport = await env.STATS.getByName(STATS_NAME).report(Date.now());
  return { status: 200, body: { ...report } };
}

/** An account as the operator sees it: its object id and its mailboxes' ids. */
interface Listed extends Omit<AccountInfo, 'mailboxes'> {
  id: string;
  mailboxes: string[];
}

/**
 * Clean-ups, for whoever holds `ADMIN_KEY`. Objects are named by their
 * Durable Object ids, as Cloudflare lists them:
 *
 * - `accounts`: which of `accounts` are claimed, by whom, since when;
 * - `forget`: erases `accounts` (with their devices' mailboxes) and
 *   `mailboxes` (ones no device uses);
 * - `recount`: sets the sign-ups to those of `accounts`, which must be
 *   every account there is.
 */
export async function admin(
  request: Request,
  env: Env,
  action: 'accounts' | 'forget' | 'recount',
): Promise<Reply> {
  if (!(await holds(request, env.ADMIN_KEY))) {
    return failure(404, 'not_found');
  }
  const body = await readBody(request, MAX_OPERATOR_BODY);
  const fields = body === null ? null : parseObject(body);
  const accounts = objectIds(fields?.accounts ?? []);
  const mailboxes = objectIds(fields?.mailboxes ?? []);
  if (accounts === null || mailboxes === null) {
    return failure(400, 'malformed');
  }
  // Every id must belong to its namespace before anything is touched, so
  // a clean-up never stops halfway over a typo.
  try {
    accounts.forEach((id) => env.ACCOUNT.idFromString(id));
    mailboxes.forEach((id) => env.MAILBOX.idFromString(id));
  } catch {
    return failure(400, 'unknown_object');
  }

  if (action === 'forget') {
    let forgotten = 0;
    for (const id of accounts) {
      const names: string[] = await env.ACCOUNT.get(env.ACCOUNT.idFromString(id)).forget();
      for (const name of names) {
        await env.MAILBOX.getByName(name).forget();
      }
      forgotten += names.length;
    }
    for (const id of mailboxes) {
      await env.MAILBOX.get(env.MAILBOX.idFromString(id)).forget();
    }
    return {
      status: 200,
      body: { accounts: accounts.length, mailboxes: forgotten + mailboxes.length },
    };
  }

  const listed: Listed[] = [];
  for (const id of accounts) {
    const info: AccountInfo | null = await env.ACCOUNT.get(env.ACCOUNT.idFromString(id)).info();
    if (info !== null) {
      listed.push({
        id,
        ...info,
        mailboxes: info.mailboxes.map((name) => env.MAILBOX.idFromName(name).toString()),
      });
    }
  }
  if (action === 'accounts') {
    return { status: 200, body: { accounts: listed } };
  }
  const days: Record<string, number> = {};
  for (const { created } of listed) {
    const day = dayOf(created);
    days[day] = (days[day] ?? 0) + 1;
  }
  await env.STATS.getByName(STATS_NAME).resetSignups(days);
  return { status: 200, body: { accounts: listed.length } };
}

/** A list of Durable Object ids, or `null` if it or any of them is malformed. */
function objectIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_OBJECTS) {
    return null;
  }
  const ids = value.filter((id): id is string => typeof id === 'string' && OBJECT_ID.test(id));
  return ids.length === value.length ? [...new Set(ids)] : null;
}
