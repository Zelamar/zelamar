import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import { dayOf, monthOf, type StatsReport, weekOf } from '../src/stats';
import {
  BASE,
  b64,
  claimBody,
  connect,
  deliver,
  device,
  devicePath,
  keys,
  post,
  random,
  registered,
  registrationBody,
  signedFetch,
  username,
  type Device,
} from './helpers';

const STATS_KEY = env.STATS_KEY;
const ADMIN_KEY = env.ADMIN_KEY;

async function report(): Promise<StatsReport> {
  const response = await exports.default.fetch(`${BASE}/v0/stats`, {
    headers: { authorization: `Bearer ${STATS_KEY}` },
  });
  expect(response.status).toBe(200);
  return response.json<StatsReport>();
}

/** Today's row of the report. */
async function today(): Promise<StatsReport['days'][number]> {
  const days = (await report()).days;
  const last = days.at(-1);
  if (last === undefined) {
    throw new Error('no days');
  }
  return last;
}

function seen(of: Device, name: string, body: unknown = { platform: 'android', version: '0.2.4' }) {
  return signedFetch(of, 'POST', `${devicePath(name, of.id)}/seen`, body);
}

function operator(path: string, body: unknown, key = ADMIN_KEY): Promise<Response> {
  return exports.default.fetch(BASE + path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${key}` },
  });
}

const accountId = (name: string): string => env.ACCOUNT.idFromName(name).toString();

describe('periods', () => {
  it('are UTC days, weeks starting on Monday, and months', () => {
    expect(dayOf(Date.parse('2026-12-07T23:59:59Z'))).toBe('2026-12-07');
    expect(weekOf(Date.parse('2026-12-07T00:00:00Z'))).toBe('2026-12-07');
    expect(weekOf(Date.parse('2026-12-13T23:59:59Z'))).toBe('2026-12-07');
    expect(weekOf(Date.parse('2026-12-06T12:00:00Z'))).toBe('2026-11-30');
    expect(weekOf(Date.parse('2027-01-01T12:00:00Z'))).toBe('2026-12-28');
    expect(monthOf(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12');
  });
});

describe('the totals', () => {
  it('are shut without the key, and with a wrong one', async () => {
    expect((await exports.default.fetch(`${BASE}/v0/stats`)).status).toBe(404);
    const wrong = await exports.default.fetch(`${BASE}/v0/stats`, {
      headers: { authorization: `Bearer ${STATS_KEY}x` },
    });
    expect(wrong.status).toBe(404);
    // The other door's key does not open this one.
    const admin = await exports.default.fetch(`${BASE}/v0/stats`, {
      headers: { authorization: `Bearer ${ADMIN_KEY}` },
    });
    expect(admin.status).toBe(404);
  });

  it('count a sign-up once, on the day it happens', async () => {
    const before = await today();
    const name = username();
    const alice = await keys();
    expect((await post('/v0/accounts', await claimBody(alice, name))).status).toBe(201);
    expect((await post('/v0/accounts', await claimBody(alice, name))).status).toBe(200);
    expect((await post('/v0/accounts', await claimBody(await keys(), name))).status).toBe(409);
    expect((await today()).signups).toBe(before.signups + 1);
  });

  it('count an account once a day, week and month, and each device once a day', async () => {
    const start = await report();
    const { name, account, device: phone } = await registered();
    const thisWeek = weekOf(Date.now());
    const cohort = (r: StatsReport): number =>
      r.cohorts.find((c) => c.week === thisWeek)?.active.at(-1) ?? 0;

    expect((await seen(phone, name)).status).toBe(200);
    expect((await seen(phone, name)).status).toBe(200);
    const first = await report();
    const day = first.days.at(-1);
    expect(day?.active).toBe((start.days.at(-1)?.active ?? 0) + 1);
    expect(day?.platforms.android).toBe((start.days.at(-1)?.platforms.android ?? 0) + 1);
    expect(day?.versions['0.2.4']).toBe((start.days.at(-1)?.versions['0.2.4'] ?? 0) + 1);
    expect(first.weeks.at(-1)?.active).toBe((start.weeks.at(-1)?.active ?? 0) + 1);
    expect(first.months.at(-1)?.active).toBe((start.months.at(-1)?.active ?? 0) + 1);
    expect(cohort(first)).toBe(cohort(start) + 1);

    // A second device of the same account: one more device, not one more account.
    const laptop = await device(account);
    const registration = await signedFetch(
      laptop,
      'PUT',
      devicePath(name, laptop.id),
      await registrationBody(laptop),
    );
    expect(registration.status).toBe(200);
    expect((await seen(laptop, name, { platform: 'windows', version: '0.2.4' })).status).toBe(200);
    const second = await report();
    expect(second.days.at(-1)?.active).toBe(day?.active);
    expect(second.days.at(-1)?.platforms.windows).toBe((day?.platforms.windows ?? 0) + 1);
    expect(second.days.at(-1)?.versions['0.2.4']).toBe((day?.versions['0.2.4'] ?? 0) + 1);
    expect(second.weeks.at(-1)?.active).toBe(first.weeks.at(-1)?.active);
  });

  it('take only a known platform and a plain version from the app', async () => {
    const { name, device: phone } = await registered();
    expect((await seen(phone, name, { platform: 'android' })).status).toBe(400);
    expect((await seen(phone, name, { platform: 'android', version: '<b>1</b>' })).status).toBe(
      400,
    );
    const before = await today();
    expect((await seen(phone, name, { platform: 'toaster', version: '1.2.3' })).status).toBe(200);
    expect((await today()).platforms.other).toBe((before.platforms.other ?? 0) + 1);
  });

  it('are told only by a registered device, signing for itself', async () => {
    const { name, account, device: phone } = await registered();
    const stranger = await device(account);
    expect((await seen(stranger, name)).status).toBe(404);
    const mallory = await device(await keys());
    expect((await seen(mallory, name)).status).toBe(401);
    const stale = await signedFetch(
      phone,
      'POST',
      `${devicePath(name, phone.id)}/seen`,
      { platform: 'android', version: '0.2.4' },
      { timestamp: Date.now() - 60 * 60 * 1000 },
    );
    expect(stale.status).toBe(400);
  });

  it('count a delivery once, however many devices it reaches, and a resend not at all', async () => {
    const alice = await registered();
    const bob = await registered();
    const before = await today();
    const id = random(16);
    const recipients = [alice.device.mailbox, bob.device.mailbox];
    expect((await deliver(id, recipients, random(64))).status).toBe(202);
    await vi.waitFor(async () => {
      expect((await today()).sends).toBe(before.sends + 1);
    });
    expect((await deliver(id, recipients, random(64))).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await today()).sends).toBe(before.sends + 1);

    // Nothing reached anyone: nothing was sent.
    expect((await deliver(random(16), [random(32)], random(64))).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await today()).sends).toBe(before.sends + 1);
  });

  it('count a call by its urgent offer', async () => {
    const bob = await registered();
    const before = await today();
    const offer = await deliver(random(16), [bob.device.mailbox], random(64), {
      'zelamar-wake': 'call',
    });
    expect(offer.status).toBe(202);
    await vi.waitFor(async () => {
      expect((await today()).calls).toBe(before.calls + 1);
    });
    expect((await today()).sends).toBe(before.sends);
  });

  it('cover sixty days, twelve weeks and twelve months, ending today', async () => {
    const r = await report();
    expect(r.days).toHaveLength(60);
    expect(r.weeks).toHaveLength(12);
    expect(r.months).toHaveLength(12);
    expect(r.days.at(-1)?.day).toBe(dayOf(Date.now()));
    expect(r.weeks.at(-1)?.week).toBe(weekOf(Date.now()));
    expect(r.months.at(-1)?.month).toBe(monthOf(Date.now()));
    expect(r.today).toBe(dayOf(Date.now()));
  });

  it('mark the weeks before counting began as unknown, not as nobody', async () => {
    const stats = env.STATS.getByName(`unit-${b64(random(6))}`);
    const now = Date.now();
    const weeksAgo = (n: number): string => weekOf(now - n * 7 * 86_400_000);
    await stats.add([
      { period: `d:${weeksAgo(3)}`, key: 'signups', by: 2 },
      { period: `w:${weekOf(now)}`, key: `cohort:${weeksAgo(3)}`, by: 1 },
    ]);
    const r = await stats.report(now);
    expect(r.accounts).toBe(2);
    expect(r.cohorts).toEqual([{ week: weeksAgo(3), size: 2, active: [null, null, null, 1] }]);
  });
});

describe('the dashboard', () => {
  it('is a page that holds no data', async () => {
    const response = await exports.default.fetch(`${BASE}/stats`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const page = await response.text();
    expect(page.toLowerCase()).toContain('<!doctype html>');
    expect(page).not.toContain(STATS_KEY);
    // Only its own script runs, and it talks only to this service.
    const policy = response.headers.get('content-security-policy') ?? '';
    const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/u.exec(policy)?.[1];
    expect(nonce).toBeDefined();
    expect(page).toContain(`<script nonce="${String(nonce)}">`);
    expect(page).not.toContain('{{nonce}}');
    expect(policy).toContain("connect-src 'self'");
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('clean-ups', () => {
  it('are shut without the admin key', async () => {
    const id = accountId(username());
    expect((await operator('/v0/admin/accounts', { accounts: [id] }, '')).status).toBe(404);
    expect((await operator('/v0/admin/forget', { accounts: [id] }, STATS_KEY)).status).toBe(404);
  });

  it('list accounts by object id, with their mailboxes', async () => {
    const { name, device: phone } = await registered();
    const nobody = accountId(username());
    const response = await operator('/v0/admin/accounts', { accounts: [accountId(name), nobody] });
    expect(response.status).toBe(200);
    const { accounts } = await response.json<{ accounts: Record<string, unknown>[] }>();
    expect(accounts).toEqual([
      {
        id: accountId(name),
        username: name,
        created: expect.any(Number) as number,
        mailboxes: [env.MAILBOX.idFromName(b64(phone.mailbox)).toString()],
      },
    ]);
  });

  it('refuse anything but object ids', async () => {
    expect((await operator('/v0/admin/accounts', { accounts: ['alice'] })).status).toBe(400);
    // A mailbox's id is not an account's.
    const mailbox = env.MAILBOX.newUniqueId().toString();
    const wrong = await operator('/v0/admin/forget', { accounts: [mailbox] });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'unknown_object' });
    const many = Array.from({ length: 101 }, () => accountId(username()));
    expect((await operator('/v0/admin/accounts', { accounts: many })).status).toBe(400);
  });

  it('forget an account and its mailboxes, freeing the name', async () => {
    const { name, device: phone } = await registered();
    const orphan = await registered();
    expect(
      (
        await operator('/v0/admin/forget', {
          accounts: [accountId(name)],
          mailboxes: [env.MAILBOX.idFromName(b64(orphan.device.mailbox)).toString()],
        })
      ).status,
    ).toBe(200);
    expect((await connect(phone.mailbox, phone.secret)) instanceof Response).toBe(true);
    expect((await connect(orphan.device.mailbox, orphan.device.secret)) instanceof Response).toBe(
      true,
    );
    expect((await post('/v0/accounts', await claimBody(await keys(), name))).status).toBe(201);
  });

  it('recount sign-ups from the accounts that are left', async () => {
    const kept = await registered();
    await registered();
    expect((await operator('/v0/admin/recount', { accounts: [accountId(kept.name)] })).status).toBe(
      200,
    );
    const r = await report();
    expect(r.accounts).toBe(1);
    expect(r.days.at(-1)?.signups).toBe(1);
  });
});
