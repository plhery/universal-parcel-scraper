import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, parse, SingaporePostTracker } from './adapter.js';
import { statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = 'RR000000005SG';
const fixture = (name = 'in-transit') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

describe('Singapore Post result projection', () => {
  it('keeps explicit scan offsets, maps each event and drops unrelated personal fields', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-03-12T14:30:03+08:00', destination_country: 'CN' });
    expect(result.events).toHaveLength(9);
    expect(result.events?.at(-1)?.stage).toBe('accepted');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(result.delivery_tracking_number).toBeUndefined();
  });

  it('reads the recipient, Speedpost’s service and the letterbox, and nothing from an empty field or a dash', () => {
    const result = parse(fixture('speedpost'), 'CZ000000005SG');
    expect(result).toMatchObject({ receiver_name: 'Ann Example', service_name: 'Speedpost Economy International - R', destination_country: 'CN' });
    expect(result).not.toHaveProperty('delivery_note');
    expect(viewerText(result)).not.toContain('Ann Example');
    const payload = fixture();
    Object.assign(payload.items[0], { recipientName: '-', serviceType: '-' });
    payload.items[0].events.unshift({ statusDescription: 'Item delivered to letterbox', date: '2026-03-14T13:00:00.000+08:00', location: '', eventDescription: 'FD' });
    const delivered = parse(payload, NUMBER);
    expect(delivered.delivery_note).toBe('letterbox');
    expect(viewerText(delivered)).not.toContain('letterbox');
    for (const field of ['receiver_name', 'service_name']) expect(delivered).not.toHaveProperty(field);
  });

  it('preserves unresolved Speedpost wall times without assigning Singapore time abroad', () => {
    const result = normalizeCarrierResult(parse(fixture('speedpost'), 'CZ000000005SG'));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: null });
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-03-12T14:30:03', provider_code: 'HC', stage: 'customs' });
    expect(result.events?.every((event) => event.time === undefined)).toBe(true);
    expect(result.events?.at(-1)?.stage).toBe('registered');
    expect(result.timezone).toBeUndefined();
  });

  it('reads Speedpost’s collection from the sender as the item accepted', () => {
    const payload = fixture('speedpost');
    const [scan] = payload.items[0].events;
    payload.items[0].events = [{ ...scan, statusDescription: 'Item collected by SingPost courier', date: '2026-03-07T10:15:00', aceStatusCode: 'AC' },
      payload.items[0].events.at(-1)];
    const result = normalizeCarrierResult(parse(payload, 'CZ000000005SG'));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['AC', 'accepted'], ['IR', 'registered']]);
  });

  it('rejects wrong and duplicate identities even when the outer request is echoed', () => {
    const payload = fixture();
    payload.items[0].trackingNumber = 'RR000000014SG';
    expect(() => parse(payload, NUMBER)).toThrow('different or ambiguous');
    payload.items[0].trackingNumber = NUMBER;
    payload.items.push(payload.items[0]);
    expect(() => parse(payload, NUMBER)).toThrow('different or ambiguous');
  });

  it('requires an explicit missing-item marker and rejects incomplete responses', () => {
    expect(() => parse(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const payload = fixture();
    payload.items[0].events = [];
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    payload.items[0].trackingNumberFound = false;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse({ ok: true, events: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const contradictory = fixture('not-found');
    contradictory.items[0].events = fixture().items[0].events;
    expect(() => parse(contradictory, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a letterbox delivery as delivered at its scan time', () => {
    const payload = fixture();
    payload.items[0].events.unshift(
      { statusDescription: 'Item delivered to letterbox', date: '2026-03-14T13:00:00.000+08:00', location: 'Example Delivery Base', eventDescription: 'FD' },
    );
    payload.items[0].events.splice(1, 0,
      { statusDescription: 'Out for delivery.', date: '2026-03-14T09:00:00.000+08:00', location: 'Example Delivery Base', eventDescription: 'AL' });
    const result = normalizeCarrierResult(parse(payload, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-14T13:00:00+08:00' });
    expect(result.events?.[1]).toMatchObject({ provider_code: 'AL', stage: 'out_for_delivery' });
    expect(normalizeCarrierResult(parse(fixture(), NUMBER)).delivered_at).toBeUndefined();
  });

  it("reads the destination post's relayed scans on its clock and in its country, and the relayed mark as no place", () => {
    const scan = (eventDescription: string, statusDescription: string, date: string, location = 'SGITEM') => ({ statusDescription, date, location, eventDescription });
    const abroad = (destinationCountry: string) => {
      const payload = fixture();
      Object.assign(payload.items[0], { destinationCountry, events: [
        scan('DI', 'Released from Custom', '2026-03-12T01:27:00.000+08:00'),
        scan('LL', `Arrival at Processing Center (Country code: ${destinationCountry})`, '2026-03-11T19:14:00.000+08:00'),
        scan('AD', `Arrival at Destination Post (Country: ${destinationCountry})`, '2026-03-08T10:14:00.000+08:00'),
        scan('DO', `Despatched to overseas (Country code: ${destinationCountry})`, '2026-03-05T16:09:20.000+08:00'),
        scan('PO', 'Item received by SingPost', '2026-03-05T12:52:14.000+08:00', 'Example Transit Centre'),
      ] });
      return payload;
    };
    const result = normalizeCarrierResult(parse(abroad('NO'), NUMBER));
    expect(result).toMatchObject({ last_update: '2026-03-12T01:27:00+01:00', destination_country: 'NO' });
    expect(result.events?.map(({ time, local_time, time_zone, time_zone_basis, location }) => ({ time, local_time, time_zone, time_zone_basis, location }))).toEqual([
      { time: '2026-03-12T01:27:00+01:00', local_time: '2026-03-12T01:27:00', time_zone: 'Europe/Oslo', time_zone_basis: 'destination', location: 'Norway' },
      { time: '2026-03-11T19:14:00+01:00', local_time: '2026-03-11T19:14:00', time_zone: 'Europe/Oslo', time_zone_basis: 'destination', location: 'Norway' },
      { time: '2026-03-08T10:14:00+01:00', local_time: '2026-03-08T10:14:00', time_zone: 'Europe/Oslo', time_zone_basis: 'destination', location: 'Norway' },
      // SingPost's own despatch keeps Singapore's clock.
      { time: '2026-03-05T16:09:20+08:00' },
      { time: '2026-03-05T12:52:14+08:00', location: 'Example Transit Centre' },
    ].map((event) => ({ local_time: undefined, time_zone: undefined, time_zone_basis: undefined, location: undefined, ...event })));
    // Once the item comes back, SingPost's receipt of the return keeps Singapore's clock.
    const returned = abroad('NO');
    returned.items[0].events.unshift(scan('RT', 'Returned from overseas (Country code: NO)', '2026-03-20T18:50:49.000+08:00'),
      scan('RS', 'Item returning in progress', '2026-03-20T11:38:03.000+08:00', '-'));
    expect(normalizeCarrierResult(parse(returned, NUMBER)).events?.slice(0, 3).map(({ time, location }) => [time, location])).toEqual([
      ['2026-03-20T18:50:49+08:00', undefined], ['2026-03-20T11:38:03+08:00', undefined], ['2026-03-12T01:27:00+01:00', 'Norway'],
    ]);
    // Its scans are the return's from there on, until the delivery to the sender, under the code of any delivery.
    const back = parse(returned, NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.map(({ stage, provider_leg }) => [stage, provider_leg]).slice(0, 3)).toEqual([['exception', 'return'], ['exception', 'return'], ['in_transit', undefined]]);
    returned.items[0].events.unshift(scan('FD', 'Returned to Sender', '2026-03-23T13:12:06.000+08:00', 'Example Delivery Base'));
    expect(parse(returned, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(parse(returned, NUMBER)).not.toHaveProperty('delivered_at');
    returned.items[0].events.splice(0, 1, scan('CU', 'Customs Release', '2026-03-20T19:00:00.000+08:00', '-'));
    expect(parse(returned, NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: 'Customs Release' });
    // A destination of several clocks lends the one most of its people keep.
    const several = normalizeCarrierResult(parse(abroad('ID'), NUMBER));
    expect(several.events?.map(({ time, time_zone, time_zone_basis, location }) => [time, time_zone, time_zone_basis, location]).slice(1, 3)).toEqual([
      ['2026-03-11T19:14:00+07:00', 'Asia/Jakarta', 'destination', 'Indonesia'], ['2026-03-08T10:14:00+07:00', 'Asia/Jakarta', 'destination', 'Indonesia']]);
    // A clock its zone skips and Singapore itself keep the time as written.
    const skipped = abroad('NO');
    skipped.items[0].events[0].date = '2026-03-29T02:30:00.000+08:00';
    expect(normalizeCarrierResult(parse(skipped, NUMBER)).events?.slice(0, 2).map(({ time, location }) => [time, location]))
      .toEqual([['2026-03-29T02:30:00+08:00', undefined], ['2026-03-11T19:14:00+01:00', 'Norway']]);
    expect(normalizeCarrierResult(parse(abroad('SG'), NUMBER)).events?.slice(0, 1).map(({ time, location }) => [time, location]))
      .toEqual([['2026-03-12T01:27:00+08:00', undefined]]);
  });

  it('reads the destination as a code or as the name Speedpost gives it', () => {
    const to = (destinationCountry: string) => {
      const payload = fixture(); payload.items[0].destinationCountry = destinationCountry;
      return parse(payload, NUMBER).destination_country;
    };
    expect(['CN', 'China (Peoples Rep)', 'Singapore', '-'].map(to)).toEqual(['CN', 'CN', 'SG', undefined]);
  });

  it('reads the Speedpost row of dashes, its status dashed or empty, as a missing item only when the marker says so', () => {
    const dashes = { statusDescription: '-', date: '-', location: '-', beatNo: '', details: '', aceStatusCode: '-' };
    const missing = fixture('not-found');
    Object.assign(missing.items[0], { itemType: 'Speedpost', events: [dashes] });
    expect(() => parse(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const blank = structuredClone(missing); blank.items[0].events[0].statusDescription = '';
    expect(() => parse(blank, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const found = structuredClone(missing); found.items[0].trackingNumberFound = 'true';
    const mixed = structuredClone(missing); mixed.items[0].events.push(fixture().items[0].events[0]);
    const dated = structuredClone(missing); dated.items[0].events[0].date = '2026-03-12T14:30:03';
    for (const payload of [found, mixed, dated]) expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['date', 'description', 'record'])('rejects an invalid latest %s instead of promoting an older scan', (mode) => {
    const payload = fixture();
    if (mode === 'date') payload.items[0].events[0].date = '2026-02-30T14:30:00+08:00';
    if (mode === 'description') payload.items[0].events[0].statusDescription = '-';
    if (mode === 'record') payload.items[0].events[0] = null;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("reads the destination post's sorting centre, after its customs, as in transit", () => {
    const payload = fixture();
    payload.items[0].events.unshift({ ...payload.items[0].events[0], eventDescription: 'LS', statusDescription: 'Receive item at sorting centre (Country: US)',
      date: '2026-03-14T08:51:00+08:00' });
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events!.slice(0, 2).map((event) => event.stage)).toEqual(['in_transit', 'customs']);
  });

  it("reads a collection point's scan as an item waiting for its recipient, and Indonesia's as its post collecting it from the customs", () => {
    const at = (country: string) => {
      const payload = fixture();
      payload.items[0].events.unshift({ ...payload.items[0].events[0], eventDescription: 'CP',
        statusDescription: `Receive item at collection point for pick-up (Country: ${country})`, date: '2026-03-14T08:51:00+08:00' });
      return parse(payload, NUMBER).current_stage;
    };
    expect(at('TR')).toBe('ready_for_pickup');
    expect(at('ID')).toBe('in_transit');
  });

  it("reads SingPost's scans under 17TRACK's codes by their wording, and no other wording", () => {
    const stage = (code: string, wording: string) => statusMap.stage(code, wording);
    expect(stage('InTransit_Arrival', 'arrival at destination post (country: th)')).toBe('in_transit');
    expect(stage('InTransit_Arrival', 'arrival at processing center (country code: us)')).toBe('in_transit');
    expect(stage('InTransit_Other', 'despatched to overseas (country code: us)')).toBe('in_transit');
    expect(stage('InTransit_Other', 'arrival at destination post (country: th), held by customs')).toBeUndefined();
    expect(stage('NEW', 'despatched to overseas')).toBeUndefined();
  });

  it('deduplicates scans and preserves unmapped status codes', () => {
    const payload = fixture();
    payload.items[0].events[0].eventDescription = 'NEW';
    payload.items[0].events.push(payload.items[0].events[0]);
    const result = parse(payload, NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.events).toHaveLength(9);
  });

  it('proves the declared capabilities with synthetic fixtures', () => {
    const result = parse(fixture(), NUMBER);
    const delivered = fixture();
    delivered.items[0].events.unshift({ statusDescription: 'Item delivered to letterbox', date: '2026-03-14T13:00:00.000+08:00', location: '', eventDescription: 'FD' });
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      delivered_at: Boolean(parse(delivered, NUMBER).delivered_at), destination_country: Boolean(result.destination_country),
      service_name: Boolean(parse(fixture('speedpost'), 'CZ000000005SG').service_name), receiver_name: Boolean(result.receiver_name),
      delivery_note: Boolean(parse(delivered, NUMBER).delivery_note) };
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    for (const capability of metadata.capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('Singapore Post retrieval', () => {
  it('uses one fresh anonymous request with the official event request body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.track({ number: 'rr 000.000-005 sg' })).resolves.toMatchObject({ current_stage: 'customs' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://www.singpost.com/api/services/track-events');
    expect(JSON.parse(String(init?.body))).toEqual({ trackingNumber: NUMBER });
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited']])('does not interpret HTTP %s as shipment absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('failure', { status: Number(status) }));
    await expect(new SingaporePostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation, validates inputs before I/O and caps the response', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new SingaporePostTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(new SingaporePostTracker({ fetcher: unused }).fetch('tracking&number')).rejects.toThrow(InvalidInputError);
    // The adapter refuses it before its lookup starts, so an ended signal does not hide it.
    await expect(adapter({ fetcher: unused, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
      .track({ number: 'tracking&number' }, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new SingaporePostTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
