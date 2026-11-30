import { describe, expect, it } from 'vitest';
import { TrawlClient } from '../../core/transport/trawl.js';
import { EasyshipTracker } from './adapter.js';

const number = process.env.EASYSHIP_TRACKING_NUMBER;
const unknown = process.env.EASYSHIP_UNKNOWN_NUMBER;
const configured = Boolean(process.env.FLARESOLVERR_URL);

describe('Easyship public browser retrieval', () => {
  it.skipIf(!configured || !number)('reads the bound shipment on its wall clocks', async () => {
    const result = await new EasyshipTracker({ trawl: TrawlClient.fromEnvironment() }).fetch(number!);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.description && event.local_time && !event.time)).toBe(true);
    expect(result.last_update).toBeNull();
  }, 75_000);

  it.skipIf(!configured || !unknown)('reads the exact missing-shipment response', async () => {
    await expect(new EasyshipTracker({ trawl: TrawlClient.fromEnvironment() }).fetch(unknown!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 75_000);
});
