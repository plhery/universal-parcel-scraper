import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, BIMAN } from './adapter.js';
import { FreightAeroTracker } from './freightAero.js';
import numbers from './numbers.json' with { type: 'json' };

const number = process.env.BIMAN_BANGLADESH_TRACKING_NUMBER ?? numbers.records[0]!.number;
const unknown = process.env.BIMAN_BANGLADESH_UNKNOWN_NUMBER;
const url = process.env.FLARESOLVERR_URL;
const environment = { env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null };
const inBrowser = () => new FreightAeroTracker({ ...environment, trawl: new TrawlClient(url!) }, BIMAN);

describe('Biman Bangladesh live tracker', () => {
  it('returns the waybill’s events on station clocks over plain HTTP', async () => {
    const result = await adapter(environment).track({ number });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.local_time && event.description)).toBe(true);
  }, 45_000);
  it('reads an invented waybill as not found over plain HTTP', async () => {
    await expect(adapter(environment).track({ number: '997-99999992' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
  it.skipIf(!url)('returns the same events from freight.aero through the browser service', async () => {
    const result = await inBrowser().fetch(number);
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.local_time && event.description)).toBe(true);
  }, 120_000);
  it.skipIf(!url || !unknown)('reads an unknown waybill as not found on freight.aero', async () => {
    await expect(inBrowser().fetch(unknown!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 120_000);
});
