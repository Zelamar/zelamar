import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          // Test-only value: an easy proof of work.
          WORK_BITS: '4',
          // No Firebase in tests: wake-ups are counted, not sent.
          FCM_SERVICE_ACCOUNT: '',
          // No TURN key in tests: calls get STUN only.
          TURN_KEY_ID: '',
          TURN_KEY_API_TOKEN: '',
          // Test-only keys for the operator's doors.
          STATS_KEY: 'test-stats-key-0123456789abcdefghijklmnop',
          ADMIN_KEY: 'test-admin-key-0123456789abcdefghijklmnop',
        },
      },
    }),
  ],
});
