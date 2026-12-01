import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import catalog from './carrier.json' with { type: 'json' };

// JKJ Express's synthetic reply in the ParcelPerfect template and a tracker's absence reply: see ../jkj-express/fixtures.
const fixture = (name: string) => readFileSync(new URL(`../jkj-express/fixtures/${name}.json`, import.meta.url), 'utf8');
const WAYBILL = (JSON.parse(fixture('synthetic-delivered')) as { results: { waybill: string }[] }).results[0]!.waybill;
const TRACKER = 'https://unionfreightservices.pperfect.com';
const json = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The tracker's public configuration, then the waybill service's reply.
const tenant = (reply: string) => vi.fn<typeof fetch>()
  .mockResolvedValueOnce(json(JSON.stringify({ homepage_url: 'https://unionfreightservices.co.za/', cryptcust: '1000.2000.3000' })))
  .mockResolvedValueOnce(json(reply));

describe('Union Freight Services on ParcelPerfect', () => {
  it('claims no shape and reads the waybill out of a link to its tracker', () => {
    expect(detectCarrierMatch(WAYBILL).candidates ?? []).not.toContain('union-freight-services');
    expect(parseTrackingInput(`${TRACKER}/?w=${WAYBILL}`)).toMatchObject({ trackingNumber: WAYBILL, carrier: 'union-freight-services' });
    expect(catalog.portal.url).toBe(`${TRACKER}/?w={trackingNumber}`);
  });

  it('asks its tenant service with the public tenant code and reads the waybill on local clocks', async () => {
    const fetcher = tenant(fixture('synthetic-delivered'));
    await expect(adapter(environment(fetcher)).track({ number: ` ${WAYBILL.toLowerCase()} ` }))
      .resolves.toMatchObject({ current_stage: 'delivered', last_update_local: '2025-03-04T12:30:09' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${TRACKER}/config/config.json`);
    const lookup = new URL(String(fetcher.mock.calls[1]![0]));
    expect(lookup.origin + lookup.pathname).toBe(`${TRACKER}/trackappservice/Json/index.php`);
    expect(Object.fromEntries(lookup.searchParams)).toEqual({ class: 'Waybill', method: 'getEventData', token_id: '1000.2000.3000',
      params: JSON.stringify({ waybill: WAYBILL, rectype: 'waybill' }) });
  });

  it('reads the tracker\'s absence reply as not found', async () => {
    await expect(adapter(environment(tenant(fixture('unknown')))).track({ number: WAYBILL })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['AB1', 'A1'.padEnd(21, 'B'), 'AB-12345']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
