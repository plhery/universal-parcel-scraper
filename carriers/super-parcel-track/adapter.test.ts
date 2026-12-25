import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CONFIG, DETAIL, HISTORY } from './adapter.js';
import { formFields, normalizeSuperParcelNumber, parseSuperParcelTracking, readSuperParcelConfig, readSuperParcelQuery } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// Synthetic replies in the layout the tracker gives: its detail page reduced to the query it signs, the config
// lookup's and the history lookup's answers for a made-up number. The delivery carrier's number is a public DPD sample.
const detail = fixture('detail.html');
const found = JSON.parse(fixture('config-found.json')) as { returnedConfig: Record<string, unknown> };
const history = JSON.parse(fixture('tracking-found.json')) as { finalRes: Record<string, unknown> };
// The config lookup's answer for a made-up number.
const missing = fixture('config-not-found.json');
const NUMBER = 'SP9999999999999980';
const READ_AT = Date.parse('2026-12-01T00:00:00Z');
// The fixture's DPD parcel number, which the tracker names as is.
const DPD_NUMBER = (history.finalRes.lastMileDetail as { num: string }).num;

const json = (body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': 'text/html; charset=UTF-8' } });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Super Parcel Track', () => {
  it('reads the rows in order, staged by the shared wording rules, with the delivery carrier', () => {
    const result = parseSuperParcelTracking(history, NUMBER, found.returnedConfig, READ_AT);
    // DPD's scans above the hand-over carry DPD's wall clock stamped as Shanghai's, and are read on Berlin's.
    expect(result.events?.slice(0, 3).map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-11-29T02:57:00+01:00', 'At parcel delivery centre.', 'in_transit'],
      ['2026-11-28T15:05:00+01:00', 'In transit.', 'in_transit'],
      ['2026-11-27T14:40:00Z', 'Delivered to local carrier', 'in_transit'],
    ]);
    // The rows come newest first but for a slip, which is put back in order.
    expect(result.events?.slice(-4).map(({ description, stage }) => [description, stage])).toEqual([
      ['Sender goods issue', undefined],
      ['Departed from sort facility', 'in_transit'],
      ['Arrived at origin facility', 'in_transit'],
      ['Shipment information received', 'registered'],
    ]);
    // DPD's data record is stamped as its scans are, though it stands among the line's first rows.
    expect(result.events?.find(({ description }) => description === 'Sender goods issue')?.time).toBe('2026-11-20T20:00:00+01:00');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'At parcel delivery centre.',
      last_update: '2026-11-29T02:57:00+01:00', delivery_carrier: 'dpd-de', delivery_tracking_number: DPD_NUMBER, destination_country: 'DE' });
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/YT9999|NL/);
    // DPD's data record among the line's first scans is a notice: the parcel keeps the stage of the scan before it.
    expect(statusMapAnswer({ carrier: 'super-parcel-track', providerCode: null, description: 'Sender goods issue' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    // A row dated after the read is not a scan yet.
    expect(parseSuperParcelTracking(history, NUMBER, found.returnedConfig, Date.parse('2026-11-28T20:00:00Z')).last_status_text).toBe('In transit.');
  });

  it('keeps the tracker\'s instants without a delivery carrier it knows the zone of', () => {
    const unknown = { ...history, finalRes: { ...history.finalRes, lastMileDetail: { carrier: 'XXPOST', num: 'AB1234' } } };
    const result = parseSuperParcelTracking(unknown, NUMBER, found.returnedConfig, READ_AT);
    expect(result.events?.slice(0, 2).map(({ time }) => time)).toEqual(['2026-11-28T18:57:00Z', '2026-11-28T07:05:00Z']);
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('asks the detail page, the config lookup and the history lookup, posting what the page signed', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(detail, { headers: { 'content-type': 'text/html; charset=utf-8' } }))
      .mockResolvedValueOnce(json(found))
      .mockResolvedValueOnce(json(history));
    await expect(tracker(fetcher).track({ number: 'sp 9999 9999 9999 9980' })).resolves.toMatchObject({ status: 'in_transit', delivery_carrier: 'dpd-de' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${DETAIL}?tracking_num=${NUMBER}`, 'GET'], [CONFIG, 'POST'], [HISTORY, 'POST'],
    ]);
    const posted = new URLSearchParams(String(fetcher.mock.calls[1]![1]!.body));
    expect([...posted]).toEqual([
      ['requestData[ipAddress]', '192.0.2.10'], ['requestData[lan_detected]', ''], ['requestData[tracking_num]', NUMBER],
      ['requestData[en_set][]', 'ipAddress'], ['requestData[en_set][]', 'tracking_num'], ['requestData[njrm]', '8c1f0a6b2d3e4f5a6b7c8d9e0f1a2b3c'],
    ]);
    expect(new URLSearchParams(String(fetcher.mock.calls[2]![1]!.body)).get('config[ao_sp0_waybillnumber]')).toBe(NUMBER);
    expect((fetcher.mock.calls[2]![1]!.headers as Record<string, string>)['X-Requested-With']).toBe('XMLHttpRequest');
  });

  it('reads the config lookup’s Not Found as a missing parcel and its other refusals as inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(detail.replaceAll(NUMBER, 'SP0000000000000001')))
      .mockResolvedValueOnce(json(missing));
    await expect(tracker(fetcher).track({ number: 'SP0000000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // A query the page did not sign is refused with another message.
    expect(() => readSuperParcelConfig({ error: 1, msg: 'unauthorized3', returnedConfig: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => readSuperParcelConfig({ ...found, returnedConfig: { ...found.returnedConfig, ao_sp0_waybillnumber: 'SP9999999999999981', way_bill_number: 'YT1' } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSuperParcelTracking({ error: 1, msg: 'Anauthorized' }, NUMBER, found.returnedConfig)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps the delivery carrier of an order without rows', () => {
    const empty = { ...history, finalRes: { ...history.finalRes, trackingList: [] } };
    expect(() => parseSuperParcelTracking(empty, NUMBER, found.returnedConfig)).toThrow(expect.objectContaining({
      name: 'NoHistoryError', deliveryCarrier: 'dpd-de', deliveryTrackingNumber: '01505533685981' }));
  });

  it('refuses a browser check, a page without its query and replies it cannot read', () => {
    expect(() => readSuperParcelQuery('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const page of ['<html></html>', detail.replace(NUMBER, 'SP9999999999999981'), detail.replace('"njrm":"8c1f', '"njrm":"zz1f')]) {
      expect(() => readSuperParcelQuery(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of [null, { error: 0, returnedConfig: [] }, { error: 0, returnedConfig: { way_bill_number: 'YT1' } }, { error: 0, returnedConfig: { ...found.returnedConfig, x: {} } }]) {
      expect(() => readSuperParcelConfig(body, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of [{ error: 0, finalRes: {} }, { error: 0, finalRes: { trackingList: [{ timeint: '1', msg: 'x' }] } }]) {
      expect(() => parseSuperParcelTracking(body, NUMBER, found.returnedConfig)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('is asked only for SP and sixteen digits', () => {
    expect(normalizeSuperParcelNumber(' sp9999999999999980 ')).toBe(NUMBER);
    for (const number of ['', 'SP999999999999998', 'YT9999999999999980', 'SP99999999999999801']) {
      expect(() => normalizeSuperParcelNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect([...formFields('config', { a: 1, b: null, c: ['x'] })]).toEqual([['config[a]', '1'], ['config[b]', ''], ['config[c][]', 'x']]);
  });
});
