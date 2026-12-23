import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { normalizeLmParcelNumber, parseLmParcel, parseLmParcelSummary } from './parser.js';
import { lmParcelStage } from './status.js';

const NUMBER = 'LM9746825104', PARTNER = 'SPXABC974682510368';
const fixture = () => ({
  summary: JSON.parse(readFileSync(new URL('./fixtures/summary.json', import.meta.url), 'utf8')),
  details: JSON.parse(readFileSync(new URL('./fixtures/details.json', import.meta.url), 'utf8')),
});
const absent = () => ({ code: '0', success: true, data: [{ searchNo: NUMBER, waybillNo: null, originTime: 0, occurTime: 0, status: 1,
  originCountry: null, targetCountry: null, routeType: null, routeContent: null, occurCountry: null, occurAddr: null }] });

describe('LM Parcel guest history', () => {
  it('decodes China-encoded wall digits with each stated offset and orders crossing instants', () => {
    const { summary, details } = fixture(), result = parseLmParcel(summary, details, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', provider_code: '1300',
      last_update: '2026-01-06T15:53:15-08:00', origin_country: 'CN', destination_country: 'US',
      delivery_tracking_number: PARTNER, expected_delivery: null });
    expect(result.events).toHaveLength(14);
    expect(result.events![1]).toMatchObject({ time: '2026-01-06T07:58:57-08:00', stage: 'out_for_delivery' });
    expect(result.events![2]).toMatchObject({ time: '2026-01-04T14:50:56-08:00', stage: 'in_transit' });
    const arrived = result.events!.findIndex(event => event.provider_code === '800');
    const departed = result.events!.findIndex(event => event.provider_code === '700');
    expect(arrived).toBeLessThan(departed);
    expect(result.events![arrived]!.time).toBe('2026-01-01T22:25:00-08:00');
    expect(result.events![departed]!.time).toBe('2026-01-02T03:00:00+08:00');
    expect(result.events!.map(event => Date.parse(event.time!))).toEqual(result.events!.map(event => Date.parse(event.time!)).sort((a, b) => b - a));
    // The delivery's words say where the parcel was left, and a place keeps its postcode.
    expect(result.events![0]).toMatchObject({ description: 'Delivered. Position: PRIVATE', location: 'Exampleville, CA 00000' });
    expect(result.events!.slice(1).every(event => !JSON.stringify(event).includes('PRIVATE'))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/operateBy|updatedTime|zipCode/);
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(deliveryHandoff('lm-parcel', NUMBER, result)).toEqual({ carrier: 'speedx', number: PARTNER, basis: 'reference' });
  });

  it('requires a whole query, whole waybill and every whole detail identity before accepting a reply', () => {
    for (const mutate of [
      (p: ReturnType<typeof fixture>) => { p.summary.data[0].searchNo += '1'; },
      (p: ReturnType<typeof fixture>) => { p.summary.data[0].waybillNo += '1'; },
      (p: ReturnType<typeof fixture>) => { p.summary.data.push(p.summary.data[0]); },
      (p: ReturnType<typeof fixture>) => { p.details.data[13].waybillNo += '1'; },
      (p: ReturnType<typeof fixture>) => { p.summary.data[0].occurTime += 1000; },
      (p: ReturnType<typeof fixture>) => { p.summary.data[0].status = 2; },
      (p: ReturnType<typeof fixture>) => { p.details.success = false; },
      (p: ReturnType<typeof fixture>) => { p.details.error = { message: 'Lookup incomplete' }; },
      (p: ReturnType<typeof fixture>) => { p.details.data[0].occurTime = 0; },
      (p: ReturnType<typeof fixture>) => { p.details.data[0].timeZone = '+14:01'; },
    ]) {
      const p = fixture(); mutate(p);
      expect(() => parseLmParcel(p.summary, p.details, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const p = fixture(); p.details.data = [];
    expect(() => parseLmParcel(p.summary, p.details, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('matches the summary to its scan by the second when the search writes milliseconds', () => {
    const p = fixture(); p.summary.data[0].occurTime += 44;
    expect(parseLmParcel(p.summary, p.details, NUMBER)).toMatchObject({ current_stage: 'delivered', provider_code: '1300' });
  });

  it('accepts only the bound empty search signature and keeps business failures distinct', () => {
    expect(() => parseLmParcelSummary(absent(), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const mutation of [
      { searchNo: NUMBER + '1' }, { waybillNo: NUMBER }, { routeType: 100 }, { occurTime: 1 }, { routeContent: 'Item information received.' },
    ]) {
      const p = absent(); Object.assign(p.data[0]!, mutation);
      expect(() => parseLmParcelSummary(p, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const [code, kind] of [[429, 'rate_limited'], [403, 'challenge'], [500, 'indeterminate']] as const) {
      expect(() => parseLmParcelSummary({ ...absent(), code }, NUMBER)).toThrow(expect.objectContaining({ kind }));
    }
  });

  it('keeps missing offsets local and unknown current codes unresolved without borrowing an old delivery', () => {
    const p = fixture(); p.summary.data[0].routeType = p.details.data[0].routeType = 9999;
    p.details.data[0].timeZone = 'Unspecified'; p.details.data[0].routeContent = 'Processing update. Recipient: PRIVATE';
    p.details.data[0].occurAddr = 'PRIVATE Street 7';
    const result = parseLmParcel(p.summary, p.details, NUMBER);
    expect(result.status).toBe('unknown'); expect(result).not.toHaveProperty('current_stage');
    expect(result.events![0]).toMatchObject({ provider_code: '9999', local_time: '2026-01-06T15:53:15', description: 'Processing update. Recipient: PRIVATE',
      location: 'PRIVATE Street 7' });
    expect(result.events![0]).not.toHaveProperty('time'); expect(result.events![0]).not.toHaveProperty('stage');

    expect(lmParcelStage('1215', 'Out for Delivery')).toBe('out_for_delivery');
    expect(lmParcelStage('1215', 'Processing at Designated Facility')).toBe('in_transit');
    expect(lmParcelStage('1215', 'Processing at Origin Facility')).toBe('in_transit');
    expect(lmParcelStage('1215', 'Parcel received by Local Facility.')).toBe('in_transit');
    expect(lmParcelStage('1215', 'Parcel departed from Facility.')).toBe('in_transit');
    expect(lmParcelStage('1215', 'In Transit to Next Facility.')).toBe('in_transit');
    expect(lmParcelStage('1215', 'Parcel is out for delivery.')).toBe('out_for_delivery');
    expect(lmParcelStage('1150', 'Delivery to local courier')).toBe('in_transit');
    expect(lmParcelStage('9999', 'Delivered')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'lm-parcel', providerCode: '430', description: 'Last mile tracking number assigned' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('reads the last mile in USPS\'s words, and by the shared rules in words the map doesn\'t know', () => {
    const read = (routeType: number, routeContent: string) => {
      const p = fixture(); p.details.data.shift();
      Object.assign(p.details.data[0], { routeType, routeContent });
      Object.assign(p.summary.data[0], { status: 3, routeType, occurTime: p.details.data[0].occurTime });
      return parseLmParcel(p.summary, p.details, NUMBER);
    };
    expect(read(1215, 'Out for Delivery, Expected Delivery Between 9:00am and 1:00pm')).toMatchObject({ status: 'out_for_delivery',
      current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    for (const wording of ['Accepted at USPS Facility', 'Arrived at USPS Facility', 'Departed USPS Facility', 'Arrived at Hub']) {
      expect(lmParcelStage('1215', wording), wording).toBe('in_transit');
    }
    expect(lmParcelStage('1300', 'Parcel has been delivered.(Other secured locations)')).toBe('delivered');
    expect(read(1215, 'Available for Pickup')).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'wording:language' });
    // The search's own state decides nothing against words only the shared rules read.
    expect(read(1300, 'Your item was delivered at the front door')).toMatchObject({ current_stage: 'delivered', current_stage_source: expect.stringMatching(/^wording:/) });
    expect(read(1215, 'Synthetic wording')).toMatchObject({ status: 'unknown' });
    expect(read(1215, 'Synthetic wording')).not.toHaveProperty('current_stage');
  });

  it('dates a scan in China that states no offset on China\'s clock, and leaves one without a country local', () => {
    const p = fixture(), first = p.details.data.at(-1);
    expect(first).toMatchObject({ routeType: 100 });
    const time = parseLmParcel(p.summary, p.details, NUMBER).events!.at(-1)!.time!;
    expect(time).toMatch(/\+08:00$/);
    Object.assign(first, { timeZone: null, occurCountry: 'CN' });
    expect(parseLmParcel(p.summary, p.details, NUMBER).events!.at(-1)).toMatchObject({ provider_code: '100', time });
    first.occurCountry = null;
    const local = parseLmParcel(p.summary, p.details, NUMBER).events!.at(-1)!;
    expect(local).toMatchObject({ provider_code: '100', local_time: time.slice(0, 19) });
    expect(local).not.toHaveProperty('time');
  });

  it('leaves customs once the clearance is complete, whenever the agent records the parcel', () => {
    const received = 'Customs clearance agent received the shipment in destnation country';
    const read = (...rows: [number, string, number][]) => {
      const p = fixture(), row = p.details.data.find(({ routeType }: { routeType: number }) => routeType === 1000);
      p.details.data = rows.map(([routeType, routeContent, hours]) => ({ ...row, routeType, routeContent, occurTime: row.occurTime + hours * 3_600_000 }));
      Object.assign(p.summary.data[0], { status: 3, routeType: rows[0]![0], occurTime: p.details.data[0].occurTime });
      return parseLmParcel(p.summary, p.details, NUMBER);
    };
    const after = read([850, received, 26], [1000, 'Customs clearance completed', 0], [800, 'Flight Arrived', -5]);
    expect(after).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'none', last_status_text: received });
    expect(after.events!.map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source])).toEqual([
      ['850', 'in_transit', 'none'], ['1000', 'in_transit', 'carrier_map'], ['800', 'in_transit', 'carrier_map']]);
    const before = read([850, received, -2], [800, 'Flight Arrived', -5]);
    expect(before).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(read([1000, 'Customs clearance completed', 0], [850, received, -2]).events!.map(({ stage }) => stage)).toEqual(['in_transit', 'customs']);
  });

  it('reads who signed for the parcel, and leaves out coordinates and links', () => {
    const p = fixture(); p.details.data[0].routeContent = 'Delivered. Signed by: Jane Example. Position: 10.123456,20.654321 https://example.test/photo';
    expect(parseLmParcel(p.summary, p.details, NUMBER)).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example',
      last_status_text: 'Delivered. Signed by: Jane Example.' });
    expect(lmParcelStage('1215', 'Parcel is out for delivery. Phone: 000 000 0000')).toBe('out_for_delivery');
  });

  it('retains administrative assignment without guessing between multiple partner references', () => {
    const p = fixture();
    p.details.data.push({ ...p.details.data[9], routeContent: 'Last mile, tracking number SPXABC974682510369' });
    const result = parseLmParcel(p.summary, p.details, NUMBER);
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result.events!.filter(event => event.provider_code === '430').every(event => event.stage === undefined)).toBe(true);
  });

  it('validates every source row beyond the bounded projection', () => {
    const p = fixture(), row = p.details.data[0];
    p.details.data = Array.from({ length: 101 }, (_, i) => ({ ...row, occurTime: row.occurTime - i * 60_000 }));
    expect(parseLmParcel(p.summary, p.details, NUMBER)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parseLmParcel(p.summary, p.details, NUMBER).events).toHaveLength(100);
    p.details.data[100].waybillNo += '1';
    expect(() => parseLmParcel(p.summary, p.details, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(normalizeLmParcelNumber(' lm 9746825104 ')).toBe(NUMBER);
  });

  it('recognizes a number from the bound search alone, with the whole budget, and absence only from the bound empty signature', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(fixture().summary))
      .mockResolvedValueOnce(json(absent()))
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(instance.recognize!(NUMBER, { budgetMs: 3_000 })).resolves.toEqual({ known: true, lastActivityLocal: '2026-01-06T15:53:15', finished: true });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.lmparcel.com/route-soa/route/findwaybill');
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(instance.recognize!('LM974682510')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
