import { describe, expect, it, vi } from 'vitest';
import { adapter, parseUpuResponse } from './adapter.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';

const number = 'EB999999987CN';
const scan = (EventCd = 'EMA', EventNm = 'Posting/Collection', EventDT = '/Date(1789202880000+0200)/') =>
  ({ EventCd, EventNm, EventDT, EventLocation: 'Sorting office', Signature: 'PRIVATE PERSON' });
const payload = (Events = [scan()]) => [{ ID: number, Events, State: 3, DestinationCountryCd: 'IN' }];
const create = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, env: {} });

describe('UPU postal tracking', () => {
  it('binds identity and preserves uncertain wall time without trusting numeric State or retaining signatures', () => {
    // A post of several clocks: its office's town isn't known.
    const american = 'EB999999987US';
    const value = parseUpuResponse([{ ...payload()[0], ID: american }], american);
    expect(value).toMatchObject({ tracking_provider: 'UPU', current_stage: 'accepted', status: 'in_transit', last_update: null,
      last_update_local: '2026-09-12T10:48:00', events: [{ local_time: '2026-09-12T10:48:00', stage: 'accepted', provider_code: 'EMA' }] });
    expect(value.events?.[0]).not.toHaveProperty('time');
    expect(value).not.toHaveProperty('discovered_carrier');
    expect(JSON.stringify(value)).not.toContain('PRIVATE');
  });

  it('reads the destination ending the import as an exception', () => {
    const value = parseUpuResponse(payload([scan(), scan('EDX', 'Import terminated', '/Date(1789289280000+0200)/')]), number);
    expect(value.events?.[0]).toMatchObject({ provider_code: 'EDX', stage: 'exception', stage_source: 'carrier_map' });
    expect(value.current_stage).toBe('exception');
  });

  it('reads a failed delivery by its code, under the name in the postal union\'s standard too', () => {
    const value = parseUpuResponse(payload([scan(), scan('EMH', 'Attempted/Unsuccessful (physical) delivery', '/Date(1789289280000+0200)/')]), number);
    expect(value.events?.[0]).toMatchObject({ provider_code: 'EMH', stage: 'failed_attempt', stage_source: 'carrier_map' });
    expect(value.current_stage).toBe('failed_attempt');
  });

  it('excludes predictions from history, status, estimates and freshness', () => {
    const value = parseUpuResponse(payload([scan(), scan('DLV', 'Estimated delivery', '2026-09-30T00:00:00Z')]), number);
    expect(value.events).toHaveLength(1);
    expect(value.current_stage).toBe('accepted');
    expect(value.expected_delivery).toBeNull();
    expect(value.last_update).toBe('2026-09-12T10:48:00+08:00');
    expect(() => parseUpuResponse(payload([scan('DLV', 'Estimated delivery')]), number)).toThrow('no actual tracking scans');
  });

  it('maps actual delivery, customs and release; deduplicates and sorts within the feed', () => {
    const customs = scan('EXB', 'Item held by export Customs/Security', '2026-09-13T10:00:00Z');
    const delivered = scan('EMI', 'Final delivery', '2026-09-14T12:00:00+02:00');
    const value = parseUpuResponse(payload([scan(), customs, delivered, delivered]), number);
    expect(value.current_stage).toBe('delivered');
    expect(value.events?.map((event) => event.stage)).toEqual(['delivered', 'customs', 'accepted']);
    expect(value.events?.[0]!.description).toBe('Final delivery');
    expect(parseUpuResponse(payload([scan('EDC', 'Item returned from Customs (import)')]), number).current_stage).toBe('in_transit');
  });

  it('keeps scans of one wall time in the feed’s order, reversed as it lists them oldest first', () => {
    const departed = '/Date(1789210080000+0200)/';
    const value = parseUpuResponse(payload([scan(), scan('EMB', 'Arrival at outward office of exchange', departed),
      scan('EMC', 'Departure from outward office of exchange', departed)]), number);
    expect(value.events?.map((event) => event.provider_code)).toEqual(['EMC', 'EMB', 'EMA']);
  });

  it('distinguishes known postal codes from wording and unresolved codes', () => {
    const value = parseUpuResponse(payload([
      scan('EDC', 'Item held by Customs', '2026-01-01T10:00:00'),
      scan('ZZ1', 'Sorted in regional hub', '2026-01-01T11:00:00'),
      scan('ZZ2', 'Unrecognized carrier message', '2026-01-01T12:00:00'),
    ]), number);
    expect(value.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['pending', 'none'], ['in_transit', 'wording:language'], ['in_transit', 'carrier_map'],
    ]);
    expect(value.current_stage_source).toBe('wording:language');
  });

  it('merges the records an item was reported under for each origin and destination pair', () => {
    const exported = { ID: number, Events: [scan('EXA', 'Item presented to export Customs/Security', '/Date(1789206480000+0200)/'), scan()],
      State: 1, DestinationCountryCd: 'CN' };
    const value = parseUpuResponse([...payload([scan(), scan('EMB', 'Arrival at outward office of exchange', '/Date(1789210080000+0200)/')]), exported], number);
    expect(value.events?.map((event) => event.provider_code)).toEqual(['EMB', 'EXA', 'EMA']);
    expect(value.current_stage).toBe('in_transit');
    expect(() => parseUpuResponse([...payload(Array.from({ length: 600 }, () => scan())), { ...exported,
      Events: Array.from({ length: 401 }, () => scan()) }], number)).toThrow('no matching shipment history');
  });

  it('handles a negative WCF offset as wall time, not a verified instant', () => {
    expect(parseUpuResponse(payload([scan('EMA', 'Posting/Collection', '/Date(1789202880000-0300)/')]), number).events?.[0])
      .toMatchObject({ local_time: '2026-09-12T05:48:00' });
  });

  it('dates a scan at an office of a country on the route that keeps one clock, and keeps every wall clock', () => {
    const at = (EventLocation: string, EventDT: string, EventCd = 'EMC') => ({ ...scan(EventCd, 'Departure from outward office of exchange', EventDT), EventLocation });
    const route = (Events: unknown[]) => [{ ID: number, Events, State: 3, OriginCountryCd: 'GB', DestinationCountryCd: 'HR' }];
    const summer = parseUpuResponse(route([scan(), at('GBLALA', '2026-10-17T03:36:00')]), number);
    expect(summer.events?.[0]).toMatchObject({ time: '2026-10-17T03:36:00+01:00', local_time: '2026-10-17T03:36:00', location: 'GBLALA' });
    expect(summer).toMatchObject({ last_update: '2026-10-17T03:36:00+01:00', last_update_local: '2026-10-17T03:36:00' });
    expect(parseUpuResponse(route([at('GBLALA', '2026-01-08T06:22:00')]), number).events?.[0]?.time).toBe('2026-01-08T06:22:00+00:00');
    expect(parseUpuResponse(route([at('HRZAGA', '2026-10-18T09:00:00', 'EMD')]), number).events?.[0]?.time).toBe('2026-10-18T09:00:00+02:00');
    // Argentina's post writes its scans of an item from abroad on UTC, and nothing settles the clock of the others.
    const argentine = (Events: unknown[], origin = 'CN') => parseUpuResponse(
      [{ ID: number, Events, State: 3, OriginCountryCd: origin, DestinationCountryCd: 'AR' }], number).events?.[0];
    expect(argentine([at('ARBUEA', '2026-09-12T23:15:00', 'EMD')])).toMatchObject({ time: '2026-09-12T23:15:00Z', time_zone: 'UTC', time_zone_basis: 'place' });
    expect(argentine([at('1406', '2026-09-12T23:15:00', 'EMI')])).toMatchObject({ time: '2026-09-12T23:15:00Z', time_zone_basis: 'destination' });
    expect(argentine([at('ARBUEA', '2026-08-12T23:15:00', 'EMD')])).not.toHaveProperty('time');
    expect(argentine([at('ARBUEA', '2026-09-12T23:15:00')])).not.toHaveProperty('time');
    // In a country of several clocks, the airport the code names tells the town's.
    const american = [{ ID: number, Events: [at('USLAXA', '2026-10-08T05:46:00')], State: 3, OriginCountryCd: 'CN', DestinationCountryCd: 'US' }];
    expect(parseUpuResponse(american, number).events?.[0]?.time).toBe('2026-10-08T05:46:00-07:00');
    // An office off the route, one no airport names and a wall clock the zone skips keep only the wall clock.
    for (const [location, wall] of [['AUSYDB', '2026-10-08T05:46:00'], ['DEFRAA', '2026-10-17T03:36:00'], ['GBLALA', '2026-03-29T01:30:00']]) {
      const value = parseUpuResponse(route([at(location!, wall!)]), number);
      expect(value.events?.[0], location).toMatchObject({ local_time: wall });
      expect(value.events?.[0], location).not.toHaveProperty('time');
      expect(value.last_update, location).toBeNull();
    }
    expect(parseUpuResponse(payload([at('GBLALA', '2026-10-17T03:36:00')]), number).events?.[0]).not.toHaveProperty('time');
  });

  it('dates the scans of offices without an office code on the clock of the post that wrote them', () => {
    const at = (EventCd: string, EventDT: string, EventLocation: string | null) => ({ EventCd, EventNm: `Synthetic ${EventCd}`, EventDT, EventLocation });
    const dated = (Events: unknown[], DestinationCountryCd: string | null = 'GB') => parseUpuResponse(
      [{ ID: number, Events, State: 3, OriginCountryCd: 'CN', DestinationCountryCd }], number)
      .events!.map((event) => [event.provider_code, event.time, event.time_zone_basis]);
    expect(dated([at('EMA', '2026-10-01T09:00:00', '000000'), at('EXA', '2026-10-02T09:00:00', 'CN0000'), at('EMC', '2026-10-05T23:50:00', 'CNSHAA'),
      at('EMD', '2026-10-05T20:00:00', 'GBLALA'), at('EMH', '2026-10-07T09:00:00', 'AB1 2CD'), at('EMI', '2026-10-08T09:00:00', null)])).toEqual([
      ['EMI', '2026-10-08T09:00:00+01:00', 'destination'], ['EMH', '2026-10-07T09:00:00+01:00', 'destination'],
      // The arrival shows an earlier clock than the departure.
      ['EMD', '2026-10-05T20:00:00+01:00', 'place'], ['EMC', '2026-10-05T23:50:00+08:00', 'place'],
      ['EXA', '2026-10-02T09:00:00+08:00', 'carrier'], ['EMA', '2026-10-01T09:00:00+08:00', 'carrier']]);
    // Sent back, the item leaves the country it reached under the sending side's codes, and the sender's post delivers it.
    expect(dated([at('EMD', '2026-10-05T09:00:00', 'GBLALA'), at('EXA', '2026-10-20T09:00:00', '000'), at('EMI', '2026-10-30T09:00:00', '200000')]).slice(0, 2))
      .toEqual([['EMI', undefined, undefined], ['EXA', undefined, undefined]]);
    expect(dated([at('EMD', '2026-10-05T09:00:00', 'GBLALA'), at('EMD', '2026-10-28T09:00:00', 'CNSHAA'), at('EMI', '2026-10-30T09:00:00', '200000')])[0])
      .toEqual(['EMI', undefined, undefined]);
    // La Poste's scans in Réunion are on Paris's clock.
    expect(dated([at('EMI', '2026-10-08T09:00:00', '97410')], 'RE')[0]).toEqual(['EMI', '2026-10-08T09:00:00+02:00', 'destination']);
    // An office off the route, its code ending with a digit.
    expect(dated([at('EMI', '2026-10-08T09:00:00', 'FRCDG1')])[0]).toEqual(['EMI', undefined, undefined]);
    // A clock ahead of the read isn't the scan's.
    expect(dated([at('EMA', '2199-10-08T09:00:00', '000000')])[0]).toEqual(['EMA', undefined, undefined]);
    // Spain's islands keep a clock of their own, and a reply can leave the destination out.
    expect(dated([at('EMI', '2026-10-08T09:00:00', '00000')], 'ES')[0]).toEqual(['EMI', undefined, undefined]);
    expect(dated([at('EMI', '2026-10-08T09:00:00', '00000')], null)[0]).toEqual(['EMI', undefined, undefined]);
  });

  it('dates no scan by its side when the item was not posted at its issuer\'s', () => {
    const value = parseUpuResponse([{ ID: number, Events: [
      { EventCd: 'EMA', EventNm: 'Posting/Collection', EventDT: '2026-10-01T09:00:00', EventLocation: '10115' },
      { EventCd: 'EMI', EventNm: 'Final delivery', EventDT: '2026-10-08T09:00:00', EventLocation: '200000' },
    ], State: 3, OriginCountryCd: 'DE', DestinationCountryCd: 'CN' }], number);
    expect(value.events!.map((event) => event.time)).toEqual([undefined, undefined]);
  });

  it('sorts the scans with an instant among themselves', () => {
    const at = (EventCd: string, EventDT: string, EventLocation: string) => ({ EventCd, EventNm: `Synthetic ${EventCd}`, EventDT, EventLocation });
    const value = parseUpuResponse([{ ID: number, Events: [at('EMD', '2026-10-05T20:00:00', 'USLAXA'), at('EMC', '2026-10-05T23:50:00', 'CNSHAA'),
      at('EMI', '2026-10-09T10:00:00', '90001')], State: 3, OriginCountryCd: 'CN', DestinationCountryCd: 'US' }], number);
    expect(value.events!.map((event) => event.provider_code)).toEqual(['EMI', 'EMD', 'EMC']);
  });

  it('keeps separate locations and codes when labels and wall times coincide', () => {
    const value = parseUpuResponse(payload([scan(), { ...scan(), EventLocation: 'Other office' },
      { ...scan(), EventCd: 'EMB' }, scan()]), number);
    expect(value.events).toHaveLength(3);
  });

  it.each([
    null, {}, [{ ID: 'EB000000014CN', Events: [scan()] }], [...payload(), { ID: 'EB000000014CN', Events: [scan()] }],
    [...payload(), { ID: number }], Array.from({ length: 11 }, () => payload()[0]),
    payload([scan('EMA', 'Posting/Collection', '/Date(1789202880000+2500)/')]),
    payload([scan('EMA', 'Posting/Collection', '2026-02-31T10:00:00Z')]),
    payload(Array.from({ length: 1001 }, () => scan())),
    [{ ID: number, Events: [null] }],
  ])('rejects invalid identity, dates or schema: %j', (value) => {
    expect(() => parseUpuResponse(value, number)).toThrow();
  });

  it('uses one bounded anonymous GET with no browser, cookie or postcode', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload()));
    const tracker = create(fetcher);
    await expect(tracker.track({ number: 'eb 999999987 cn', postcode: 'PRIVATE' }, { budgetMs: 1000 }))
      .resolves.toMatchObject({ tracking_provider: 'UPU' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![0]).toBe(`https://globaltracktrace.ptc.post/gtt.api/service.svc/rest/ItemTTWithTrans/${number}/EN`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) });
    expect(fetcher.mock.calls[0]![1]?.headers).toEqual({ 'User-Agent': DEFAULT_USER_AGENT });
    expect(fetcher.mock.calls[0]![1]?.body).toBeUndefined();
  });

  it.each(['', '[]'])('classifies an empty lookup as parcel-specific, not a provider outage', async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    await expect(create(fetcher).track({ number })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('preserves HTTP rate limits without a retry or CAPTCHA fallback', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '120' } }));
    await expect(create(fetcher).track({ number })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120000 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('rejects ineligible numbers, oversized responses and HTML', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const value of ['1234567890', 'EB000000006CN', 'https://private.invalid']) {
      await expect(create(fetcher).track({ number: value })).rejects.toThrow();
    }
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(new Response('oversize', { headers: { 'Content-Length': '2000001' } }))
      .mockResolvedValueOnce(new Response('<html>Maintenance</html>'));
    await expect(create(fetcher).track({ number })).rejects.toThrow('large response');
    await expect(create(fetcher).track({ number })).rejects.toThrow('invalid tracking response');
  });

  it('propagates cancellation and the whole-request deadline to the network', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const controller = new AbortController();
    const pending = create(fetcher).track({ number }, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'transport' });
    await expect(create(fetcher).track({ number }, { budgetMs: 20 })).rejects.toMatchObject({ kind: 'transport' });
  });
});
