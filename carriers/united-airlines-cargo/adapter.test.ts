import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { adapter, PAGE } from './adapter.js';
import { normalizeUnitedWaybill, parseUnitedPage } from './parser.js';

type Json = Record<string, unknown>;
interface Leg extends Json { itin_mvt_sts_list: Json[] }
interface Found { master_consignment_dtl: Json & { mvt_sts_list: Json[]; master_consignment_customs_sts: Json & { customs_event: Json[] } }; itinerary_list: Leg[] }
const NUMBER = '016-78756436';
const found = (): Found => (JSON.parse(readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8')) as
  { props: { pageProps: { api: { tracking: [Found] } } } }).props.pageProps.api.tracking[0];
const page = (...tracking: unknown[]) => '<!DOCTYPE html><html><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">'
  + `${JSON.stringify({ props: { pageProps: { api: { tracking } } } })}</script></body></html>`;
const unknown = { error_code: 'BTKNG-APPL-CARUNAV', error: 'Cargo ID unavailable for the given AWB/JRN number', parameterType: 'AWB' };
/** The waybill with other milestones of its own, customs messages and flights. */
const changed = (own: Json[], customs: Json[] = [], legs: Leg[] = [], master: Json = {}) => {
  const record = found();
  const { master_consignment_dtl: dtl } = record;
  return page({ ...record, itinerary_list: legs, master_consignment_dtl: { ...dtl, ...master, mvt_sts_list: own,
    master_consignment_customs_sts: { ...dtl.master_consignment_customs_sts, customs_event: customs } } });
};
const row = (sts_code: string, sts_description: string, station: string, local: string, zulu: string, extra: Json = {}) =>
  ({ sts_code, sts_description, station, sts_date_time_local: local, sts_date_time_zulu: zulu, pieces: 1, inactive: 'N', ...extra });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('United Cargo', () => {
  it('takes the prefix 016 and eight digits with their check digit, and hyphenates them', () => {
    for (const number of [NUMBER, '01678756436', ' 016 7875 6436 ', '78756436']) expect(normalizeUnitedWaybill(number)).toBe(NUMBER);
    for (const number of ['016-78756435', '017-78756436', '016-7875643', 'ABCDEFGH']) {
      expect(() => normalizeUnitedWaybill(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the milestones and customs messages newest first, with the offset of each station', () => {
    const result = parseUnitedPage(page(found()), NUMBER);
    expect(result.events!.map(({ time, location, provider_code, description, stage }) => [time, location, provider_code, description, stage])).toEqual([
      ['2026-02-27T16:59:00-06:00', 'MSP', 'AWD', 'Documents Delivered', undefined],
      ['2026-02-27T07:53:00-06:00', 'MSP', 'DLV', 'Delivered', 'delivered'],
      // Chicago, the port of entry, which the goods had left.
      ['2026-02-18T14:37:00-06:00', undefined, '1C', 'Entry processed:CBP general examination', 'customs'],
      ['2026-02-17T21:29:00-06:00', undefined, '12', 'In-bond Arrival at Dest by BOL Received', undefined],
      ['2026-02-17T20:29:13-06:00', 'MSP', 'RCF', 'Received from Flight (UA0237)', 'in_transit'],
      ['2026-02-17T20:29:00-06:00', 'MSP', 'AWR', 'Documents Received (UA0237)', undefined],
      ['2026-02-17T19:39:38-06:00', 'MSP', 'ARR', 'Arrived (UA0237)', 'in_transit'],
      ['2026-02-17T18:06:56-06:00', 'ORD', 'DEP', 'Departed (UA0237)', 'in_transit'],
      ['2026-02-17T09:20:00-06:00', 'ORD', 'MAN', 'Manifested (UA0237)', 'in_transit'],
      ['2026-02-17T02:36:00-06:00', 'ORD', '85', 'BTA FDA Prior Notice data satisfied by FDA', undefined],
      ['2026-02-17T02:36:00-06:00', 'ORD', '88', 'BTA FDA prior Notice data not on file', undefined],
      ['2026-02-14T15:11:00-06:00', 'ORD', 'AWR', 'Documents Received (UA0958)', undefined],
      ['2026-02-14T12:19:13-06:00', 'ORD', 'RCF', 'Received from Flight (UA0958)', 'in_transit'],
      ['2026-02-14T10:38:32-06:00', 'ORD', 'ARR', 'Arrived (UA0958)', 'in_transit'],
      // Sent while the goods were over the Atlantic.
      ['2026-02-14T05:13:00-06:00', undefined, '1D', 'In-bond movement authorized by CBP', undefined],
      ['2026-02-14T07:37:14Z', 'LHR', 'DEP', 'Departed (UA0958)', 'in_transit'],
      ['2026-02-14T01:15:00Z', 'LHR', 'MAN', 'Manifested (UA0958)', 'in_transit'],
      ['2026-02-14T01:13:04Z', 'LHR', 'BKD', 'Booking confirmed (UA0958)', undefined],
      ['2026-02-13T17:01:00Z', 'LHR', 'AWR', 'Documents Received (UA5494)', undefined],
      ['2026-02-13T11:01:13Z', 'LHR', 'RCF', 'Received from Flight (UA5494)', 'in_transit'],
      ['2026-02-12T07:00:00Z', 'MAN', 'DEP', 'Departed (UA5494)', 'in_transit'],
      ['2026-02-11T23:22:43Z', 'MAN', 'RCS', 'Received from Shipper', 'accepted'],
      // Booked in Chicago, one booking for two flights.
      ['2026-02-10T05:19:19-06:00', undefined, 'BKD', 'Booking confirmed (UA5494, UA0237)', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', provider_code: 'DLV',
      last_update: '2026-02-27T07:53:00-06:00', delivered_at: '2026-02-27T07:53:00-06:00', service_name: 'General Freight', weight_kg: 17.8,
      destination_country: 'US', expected_delivery: null });
  });

  it('delivers a shipment once all its pieces are collected at the destination', () => {
    const notified = row('NFD', 'Notified', 'MSP', '2026-02-18 08:00:00', '2026-02-18 14:00:00', { pieces: 3 });
    const first = row('DLV', 'Delivered', 'MSP', '2026-02-18 10:00:00', '2026-02-18 16:00:00');
    const rest = row('DLV', 'Delivered', 'MSP', '2026-02-19 10:00:00', '2026-02-19 16:00:00', { pieces: 2 });
    expect(parseUnitedPage(changed([notified], [], [], { pieces: 3 }), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(parseUnitedPage(changed([first, notified], [], [], { pieces: 3 }), NUMBER)).toMatchObject({ current_stage: 'in_transit' });
    expect(parseUnitedPage(changed([rest, first, notified], [], [], { pieces: 3 }), NUMBER))
      .toMatchObject({ status: 'delivered', delivered_at: '2026-02-19T10:00:00-06:00' });
    // Handed over between flights.
    expect(parseUnitedPage(changed([{ ...first, station: 'ORD' }]), NUMBER)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('leaves out an inactive milestone and reads a code it does not know by its wording', () => {
    const accepted = row('RCS', 'Received from Shipper', 'MAN', '2026-02-11 23:22:43', '2026-02-11 23:22:43');
    const undone = row('DLV', 'Delivered', 'MSP', '2026-02-12 10:00:00', '2026-02-12 16:00:00', { inactive: 'Y' });
    expect(parseUnitedPage(changed([undone, accepted]), NUMBER)).toMatchObject({ current_stage: 'accepted', events: [{ provider_code: 'RCS' }] });
    const held = { awb_customs_sts_code: '1H', awb_customs_sts_description: 'Held by customs', customs_date_time_local: '2026-02-13 10:00:00',
      customs_date_time_zulu: '2026-02-13 16:00:00', airport: 'ORD', pieces: 1 };
    expect(parseUnitedPage(changed([accepted], [held]), NUMBER).events![0]).toMatchObject({ provider_code: '1H', stage: 'customs' });
  });

  it("keeps the station's clock alone when its UTC copy is not that clock", () => {
    const result = parseUnitedPage(changed([row('RCS', 'Received from Shipper', 'MAN', '2026-02-11 23:22:43', '2026-12-22 03:18:47')]), NUMBER);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-02-11T23:22:43' });
    expect(result.events![0]).toMatchObject({ local_time: '2026-02-11T23:22:43' });
    expect(result.events![0]).not.toHaveProperty('time');
  });

  it('tells an unknown waybill, one without milestones, another waybill and a changed page apart', () => {
    const kind = (html: string) => { try { parseUnitedPage(html, NUMBER); return 'read'; } catch (error) { return (error as { kind?: string }).kind; } };
    expect(kind(page(unknown))).toBe('not_found');
    expect(kind(page({ error_code: 'BTKNG-APPL-OTHER', error: 'Service unavailable' }))).toBe('indeterminate');
    expect(() => parseUnitedPage(changed([]), NUMBER)).toThrow(expect.objectContaining({ reason: 'listed' }));
    expect(kind(changed([], [], [], { awb_number: '12345675' }))).toBe('indeterminate');
    expect(kind(page())).toBe('schema');
    expect(kind(page({}))).toBe('schema');
    expect(kind('<html><title>Track Shipments</title></html>')).toBe('schema');
    expect(kind('<html><title>Access Denied</title></html>')).toBe('challenge');
  });

  it("asks the page at the hyphenated waybill with the library's user agent", async () => {
    const fetcher = vi.fn(async () => new Response(page(found()), { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    await expect(adapter(environment(fetcher as unknown as typeof fetch)).track({ number: '01678756436' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe(`${PAGE}${NUMBER}`);
    expect(new Headers(init.headers).get('user-agent')).toBe(DEFAULT_USER_AGENT);
  });

  it('retries a reset connection once, and never a refusal', async () => {
    const reset = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(new Response(page(unknown)));
    await expect(adapter(environment(reset)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(reset).toHaveBeenCalledTimes(2);
    for (const [status, kind] of [[403, 'challenge'], [429, 'rate_limited'], [302, 'transport']] as const) {
      const refused = vi.fn(async () => new Response('Access Denied', { status }));
      await expect(adapter(environment(refused as unknown as typeof fetch)).track({ number: NUMBER }), String(status)).rejects.toMatchObject({ kind });
      expect(refused).toHaveBeenCalledTimes(1);
    }
  });

  it('is offered and asked about waybills from 016 whose last digit can be the check digit', async () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates('01678756436').map(({ carrier }) => carrier)).toContain('united-airlines-cargo');
    for (const number of ['01678756437', '01778756436', '0167875643']) expect(detectCarrierMatch(number).candidates, number).not.toContain('united-airlines-cargo');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(page(found()))).mockResolvedValueOnce(new Response(page(unknown)));
    const { recognize } = adapter(environment(fetcher));
    await expect(recognize!('01678756436')).resolves.toMatchObject({ known: true, finished: true });
    await expect(recognize!('01612345675')).resolves.toEqual({ known: false });
    await expect(recognize!('01678756435')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
