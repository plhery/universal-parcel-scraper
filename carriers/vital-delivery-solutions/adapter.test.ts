import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rapidShipLookup } from '../wpx/rapidship.js';
import { adapter, TENANT } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The synthetic order's number, and an invented one the tracker holds nothing for.
const ORDER = '1110101';
const UNKNOWN = '58316247';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }))));

describe('Vital Delivery Solutions', () => {
  it('takes the courier\'s names, claims no shape and reads the number out of a link to its tenant', () => {
    for (const name of ['Vital Delivery Solutions', 'Vital Delivery Solutions LLC', 'Green Mountain Messenger', 'Green Mountain Messenger Service']) expect(carrierIdFromName(name), name).toBe('vital-delivery-solutions');
    expect(detectCarrierMatch(ORDER).candidates ?? []).not.toContain('vital-delivery-solutions');
    expect(parseTrackingInput(`https://01110.cxtsoftware.net/rapidship/#/track-order;trackingId=${ORDER}`)).toMatchObject({ trackingNumber: ORDER, carrier: 'vital-delivery-solutions' });
  });

  it('posts the whole number to its own tenant\'s search and reads the order\'s milestones', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('found.json'), { status: 200 }));
    const result = await adapter(environment(fetcher)).track({ number: ` ${ORDER} ` });
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-11-30T21:47:09.000Z', 'EXAMPLE TOWN, VT', 'Delivered', 'delivered'],
      ['2026-11-30T18:05:31.000Z', 'EXAMPLE CITY, VT', 'Picked up', 'accepted'],
      ['2026-11-30T16:12:00.000Z', undefined, 'Ordered', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-11-30T21:47:09.000Z', expected_delivery: null });
    const [url, init] = fetcher.mock.calls[0]!;
    const sent = new URL(String(url));
    expect(`${sent.origin}${sent.pathname}`).toBe(rapidShipLookup(TENANT));
    expect(sent.host).toBe('01110.cxtsoftware.net');
    expect(Object.fromEntries(sent.searchParams)).toMatchObject({ trackingType: 'TRACKING', pageNum: '1', pageSize: '12' });
    expect(init).toMatchObject({ method: 'POST', body: `"${ORDER}"`, redirect: 'manual' });
    expect(init!.headers).toMatchObject({ CallingApplication: 'Rapidship', Origin: 'https://01110.cxtsoftware.net', Referer: 'https://01110.cxtsoftware.net/rapidship/' });
  });

  it('reads no rows as not found under its own name, and other answers as failures', async () => {
    await expect(answering(fixture('not-found.json')).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found', provider: 'Vital Delivery Solutions' });
    await expect(answering(fixture('not-found.json')).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(answering(JSON.stringify({ errorCode: '40', generalMsg: 'The data failed validation' }), 400).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answering('', 429).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answering('', 403).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['123', 'ABCDEFG', '4100,0123', `A${'1'.repeat(30)}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
