/**
 * The page that shows the totals (ADR-0023). It holds no data: it reads
 * the key from its address's fragment, which never leaves the browser, and
 * asks `/v0/stats` with it. Like the totals, it is not there while
 * `STATS_KEY` is unset.
 */
import { toBase64Url } from './bytes';
import page from './dashboard.html';
import { json } from './http';
import { opens } from './operator';

export function dashboard(env: Env): Response {
  if (!opens(env.STATS_KEY)) {
    return json({ error: 'not_found' }, 404);
  }
  // Only this page's own script and styles run; it talks only to this service.
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  return new Response(page.replaceAll('{{nonce}}', nonce), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        'img-src data:',
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
    },
  });
}
