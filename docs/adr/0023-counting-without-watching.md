# 0023. Count without watching

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Sign-up opened to everyone on 2026-12-07 (ADR-0022). From that day the CEO
needs to know how many people use Zelamar, how many come back, and whether
they write and call.

The usual tools record events per user: who opened the app, when, on which
device. Zelamar promises the opposite: the service knows as little as it
can (ADR-0012). The CEO chose to count totals only, never who.

## Decision

**The service keeps totals by day, week and month.** One `Stats` Durable
Object holds counters: a period and what is counted. Periods:
- `d:2026-12-07` is a UTC day;
- `w:2026-12-07` is a week, named by its Monday;
- `m:2026-12` is a month.

There are no rows per person, and nothing is sent to anyone else.

**What is counted, and where:**

| Count | When | Where |
|---|---|---|
| Sign-ups | a name is claimed for the first time | the `Account` object, when it is created |
| Active accounts, by day, week and month | an account's app tells the service it is in use, the first time in that period | the `Account` object |
| Weekly cohorts | as above, by the week the account signed up | the `Account` object |
| Devices by platform and by app version | a device tells the service it is in use, the first time that day | the `Account` object |
| Sends | a delivery that reaches at least one new mailbox; a resend is not counted again | the Worker |
| Calls | a delivery marked urgent, which is a call's offer (ADR-0019) | the Worker |

**Being counted as active.** Once a UTC day, the app sends
`POST /v0/accounts/{username}/devices/{device}/seen`, signed by the device
(`protocol/directory.md`). The body is the platform and the app version,
nothing else. The app sends it only when Zelamar is on screen, or when the
person sends a message. A push wake-up in the background never counts.

**What each account keeps** is only the last day it was seen, and for each
device the last day it was seen. That is the least that stops a person
from being counted twice in a day, week or month. A new period starts the
count again; the old day is overwritten.

**The operator's doors.** Two secrets open two routes:
- `STATS_KEY` opens the totals, `GET /v0/stats`. The page `/stats` shows
  them in charts. The page holds no data: the key travels in the
  address's fragment, which never leaves the browser.
- `ADMIN_KEY` opens the clean-ups, `POST /v0/admin/{accounts,forget,recount}`.
  They take Durable Object ids, as Cloudflare lists them. They can list
  which names exist, erase an account with its devices' mailboxes, and set
  the sign-up count from the accounts that are left.

While a key is unset, its door is shut and looks like no route at all.
`ADMIN_KEY` is set only for a clean-up and deleted right after it.

**Starting clean.** Before the counts mean anything, the test accounts
are erased and the real ones kept. Sign-ups are then counted again from
the days the remaining accounts were created. Activity before counting
began is unknown, and the page shows it as unknown, never as zero.

## Consequences

- The CEO sees users, retention and use without anyone's activity being
  recorded. The service learns one new thing about each account: the last
  day it was used.
- Each send costs one more Durable Object request (`Stats.add`), outside
  the sender's wait. On the Workers Free plan that counts toward the
  100,000 requests a day (ADR-0022). If the single `Stats` object ever
  becomes a bottleneck, the counts can be batched per Worker or moved to
  Workers Analytics Engine.
- Sends include read receipts and other signals, since the service cannot
  tell them from messages. The page says so.
- Days are UTC, not the reader's local days.
- Counts from apps older than 0.2.4 are missing: they never send `seen`.
  Sign-ups, sends and calls are counted for every app.
- Anyone holding `ADMIN_KEY` can erase accounts. It lives only in the
  CTO's sealed secrets, never in a shortcut, and is deleted after use.
