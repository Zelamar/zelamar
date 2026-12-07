# 0022. Open sign-up

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

During the closed beta, every new username needed a single-use invite code
(ADR-0012). The codes kept the service small while it was tested, kept bots
out, and made joining feel personal.

On 2026-12-07 the CEO opened Zelamar to users: anyone may sign up.

## Decision

**Choosing a name is the whole sign-up.**
- The app asks for a name and nothing else.
- The service no longer asks for an invite. An `invite` field sent by an
  older app is ignored, so older apps keep signing up.
- The `Invites` Durable Object, the invite key and the tools that made
  codes are removed (wrangler migration `v6`).

**What still stands in a bot's way**, all from ADR-0012:
- a proof of work per username (21 bits, a second or two on a phone);
- a rate limit per network address (5 claims a minute);
- the reserved-name list.

**The heartbeat costs nothing.** An open service means many devices
connected all day. Each one checks its connection every 20 seconds
(`protocol/delivery.md`). Since version 0.2.3 it does so with WebSocket
protocol pings. Cloudflare answers those itself, without waking the
mailbox, and does not count them as requests. Version 0.2.2 sent the text
`ping` instead; the mailbox still answers it with `pong`, but those
messages count toward the daily request quota.

## Consequences

- Anyone can take any free name. Squatting popular names costs only the
  proof of work. If that becomes a problem, raise `WORK_BITS` together with
  an app update, since the app has the difficulty built in.
- Nothing limits sign-ups in total. If the account is on the Workers Free
  plan, the service stops for everyone, until 00:00 UTC, once any daily
  limit is spent:
  - Durable Objects: 100,000 requests and 13,000 GB-s a day.
  - Each signed-up device costs a few requests a day even when idle.
  - The Workers Paid plan ($5 a month) lifts these limits. Watch usage
    after launch.
- Invites can come back. The old design is in ADR-0012 and in git history.
