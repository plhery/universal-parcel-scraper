import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

describe('Correos de El Salvador live retrieval', () => {
  // Cloudflare puts a browser check in front of the service, so the lookup needs the browser service.
  it.skipIf(!process.env.CORREOS_EL_SALVADOR_TRACKING_NUMBER || !process.env.FLARESOLVERR_URL)(
    'retrieves dated scans for the requested item with providers disabled', async () => {
      const number = process.env.CORREOS_EL_SALVADOR_TRACKING_NUMBER!;
      const answer = await createTracker({ providers: [], trawlUrl: process.env.FLARESOLVERR_URL })
        .track({ number, carrier: 'correos-el-salvador' });
      expect(answer).toMatchObject({ carrier: 'correos-el-salvador', source: 'correos-el-salvador', attempts: [{ source: 'correos-el-salvador', kind: 'ok' }] });
      expect(answer.result.events.length).toBeGreaterThan(0);
      // Every scan is dated and names its office; only one at another post's office keeps a wall clock.
      expect(answer.result.events.every((event) => event.description && event.location
        && (/Z$/.test(String(event.time)) || WALL_CLOCK.test(String(event.local_time))))).toBe(true);
    }, 75_000);
});
