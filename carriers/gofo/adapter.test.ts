import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../../core/adapter/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GofoTracker } from './adapter.js';
import { GOFO_CANADA, GOFO_US, normalizeGofoNumber, parseGofo } from './parser.js';
import { gofoStatus, gofoSummaryStatus, statusMap } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = 'GFUS00000000000001';
const OTHER = 'GFUS00000000000002';
const SHIPPER = 'AA-0000000000000000000-0';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const counterFixture = () => JSON.parse(readFileSync(new URL('./fixtures/public-counter.json', import.meta.url), 'utf8'));
const item = (value: ReturnType<typeof fixture>) => value.data.success[0];
const bind = (value: ReturnType<typeof fixture>) => { item(value).lastTrackEvent = { ...item(value).trackEventList[0] }; item(value).trackEventCount = item(value).trackEventList.length; };

describe('GOFO US history', () => {
  it('accepts a larger counter while the public list runs from label creation to the current summary', () => {
    const result = parseGofo(counterFixture(), NUMBER);
    expect(result.events).toHaveLength(14);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-01-20T15:00:00-08:00', delivered_at: '2026-01-20T15:00:00-08:00' });
    expect(result.events?.[2]).toMatchObject({ description: 'Delivery Exception, Business Closed.', provider_code: '206', stage: 'failed_attempt' });
    // Collected from the sender: the pick-up's start is no receipt yet, its success is.
    expect(result.events?.filter((event) => ['216', '801'].includes(String(event.provider_code))).map((event) => [event.provider_code, event.stage]))
      .toEqual([['801', 'accepted'], ['216', 'registered']]);
    // So is a shipping partner's collection for GOFO, before GOFO holds the parcel.
    for (const code of ['813', '816']) {
      expect(gofoStatus(code, 'Picked up by Shipping Partner, GOFO Awaiting Item'), code).toEqual({ status: 'in_transit', stage: 'accepted' });
    }
    expect(result.events?.at(-1)).toMatchObject({ stage: 'registered', time: '2026-01-14T04:30:00-08:00' });
    for (const field of ['processContent', 'processDeptId', 'processSecondCode', 'processTimeZone']) {
      const wrongSummary = counterFixture(); item(wrongSummary).lastTrackEvent[field] = 'Different';
      expect(() => parseGofo(wrongSummary, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const wrongIdentity = counterFixture(); item(wrongIdentity).trackEventList.at(-1).trackingNumber = OTHER;
    expect(() => parseGofo(wrongIdentity, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('drops the support line GOFO appends to a scan, as its public page does, and keeps any other wording', () => {
    const description = (processContent: string) => {
      const value = counterFixture(); item(value).trackEventList[2].processContent = processContent;
      return parseGofo(value, NUMBER).events?.[2]!.description;
    };
    for (const line of ['For Delivery Issues & Tracking Support, Contact GOFO at +1 949 688-6032 or cs@mail.gofoexpress.com',
      'for delivery issues & tracking support, contact gofo at +1 000 000-0000 or support@example.com',
      'FOR DELIVERY ISSUES AND TRACKING SUPPORT, CONTACT GOFO AT support@example.com OR (000) 000-0000.',
      'Para problemas de entrega y soporte de seguimiento, comuníquese con GOFO al +1 000 000-0000 o support@example.com']) {
      expect(description(`Delivery Exception, Business Closed.\n ${line}`)).toBe('Delivery Exception, Business Closed.');
    }
    const line = 'For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000 or support@example.com';
    for (const kept of [line, `${line}. Held at the station.`, 'Delivery Exception, Business Closed. Contact the sender at support@example.com']) {
      expect(description(kept)).toBe(kept);
    }
  });
  it('keeps a larger counter inconclusive when the list is cut at either end', () => {
    const oldest = counterFixture(); item(oldest).trackEventList.pop();
    const older = counterFixture(); item(older).trackEventList.splice(-5);
    const newest = counterFixture(); item(newest).trackEventList.splice(0, 2);
    for (const value of [oldest, older, newest]) expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const counted = counterFixture(); item(counted).trackEventList.pop(); item(counted).trackEventCount = 13;
    expect(parseGofo(counted, NUMBER).events).toHaveLength(13);
  });
  it.each([undefined, '15', 3, 0, -1, 4.5, Number.NaN, Number.POSITIVE_INFINITY, 501])('rejects contradictory or unbounded public counter %s', count => {
    const value = fixture(); item(value).trackEventCount = count;
    expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('binds both identities and uses per-scan offsets, keeping the delivery wording and the weight', () => {
    const result = normalizeCarrierResult(parseGofo(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-04T12:00:00-08:00', delivered_at: '2026-01-04T12:00:00-08:00', expected_delivery: null, destination_country: 'US',
      service_name: 'GOFO EXPRESS', weight_kg: 0.5 });
    // GOFO writes a number, a national service at times text; a parcel nobody weighed has zero or none.
    for (const [weight, read] of [['0.612', 0.612], [0, undefined], [null, undefined], ['1 lb', undefined]] as const) {
      const value = fixture(); item(value).weight = weight;
      expect(parseGofo(value, NUMBER).weight_kg, String(weight)).toBe(read);
    }
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(parseGofo(counterFixture(), NUMBER)).not.toHaveProperty('service_name');
    expect(result.events).toHaveLength(4);
    expect(result.events?.[0]).toMatchObject({ time: result.last_update, description: 'Delivered, Door/Yard. PRIVATE_SYNTHETIC_DETAIL',
      location: 'Example City, EX', stage: 'delivered' });
    expect(result.last_status_text).toBe('Delivered, Door/Yard. PRIVATE_SYNTHETIC_DETAIL');
    expect(JSON.stringify(result)).not.toMatch(/processDept|proof/);
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const active = fixture(); item(active).trackEventList.shift(); item(active).estimatedArrivalTime = '2026-01-08'; bind(active);
    const paired = JSON.parse(JSON.stringify(fixture()).replaceAll(`"trackingNumber":"${NUMBER}"`, '"trackingNumber":"CR000000000001"'));
    const evidence: Record<string, boolean> = { history: !!result.events?.length, location: !!result.events?.some(event => event.location), delivered_at: !!result.delivered_at,
      service_name: !!result.service_name, eta: !!parseGofo(active, NUMBER).expected_delivery, weight: !!result.weight_kg, canonical_tracking_number: !!parseGofo(paired, 'CR000000000001').canonical_tracking_number,
      delivery_note: !!result.delivery_note };
    for (const capability of metadata.capabilities) expect(evidence[capability], capability).toBe(true);
  });

  it('gives where the parcel was left as the note only the owner reads', () => {
    const result = normalizeCarrierResult(parseGofo(fixture(), NUMBER));
    expect(result.delivery_note).toBe('Door/Yard');
    expect(viewerText(result)).not.toMatch(/Door\/Yard|PRIVATE_SYNTHETIC_DETAIL/);
    for (const [wording, left] of [['Delivered, Mail Room.', 'Mail Room'], ['Delivered, Left with Individual', 'Left with Individual'], ['Delivered', undefined],
      ['Delivered, Individual Picked Up at Post Office.', undefined], ['Delivered, To Agent for Final Delivery.', undefined]] as const) {
      const value = fixture(); item(value).trackEventList[0].processContent = wording; bind(value);
      expect(parseGofo(value, NUMBER).delivery_note, wording).toBe(left);
    }
  });

  it('rejects mismatched, duplicate and per-scan identities', () => {
    const waybill = fixture(); item(waybill).waybillNo = OTHER;
    const tracking = fixture(); item(tracking).trackingNumber = OTHER;
    const duplicate = fixture(); duplicate.data.success.push(item(duplicate));
    const scan = fixture(); item(scan).trackEventList[1].trackingNumber = OTHER;
    for (const value of [null, {}, waybill, tracking, duplicate, scan]) expect(() => parseGofo(value, NUMBER)).toThrow();
  });

  it('binds the waybill when GOFO shows the shipper reference as the tracking number', () => {
    const value = fixture(); item(value).trackingNumber = SHIPPER; item(value).trackEventList[1].trackingNumber = SHIPPER;
    const result = parseGofo(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-01-04T12:00:00-08:00' });
    expect(JSON.stringify(result)).not.toContain(SHIPPER);
    for (const reference of [OTHER, 'gfus-0000 0000 0000 02', '', ' ', null, 42]) {
      const other = fixture(); item(other).trackingNumber = reference;
      expect(() => parseGofo(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const scan = fixture(); item(scan).trackingNumber = SHIPPER; item(scan).trackEventList[1].trackingNumber = NUMBER;
    expect(() => parseGofo(scan, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['GF0000000000001', 'CR000000000001'])('tracks the older %s waybill series and binds it like a GFUS number', (waybill) => {
    const value = fixture();
    for (const row of [item(value), ...item(value).trackEventList]) {
      if (row.waybillNo != null) row.waybillNo = waybill;
      if (row.trackingNumber != null) row.trackingNumber = waybill;
    }
    bind(value);
    expect(parseGofo(value, waybill.toLowerCase())).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    const shipper = structuredClone(value);
    for (const row of [item(shipper), ...item(shipper).trackEventList]) if (row.trackingNumber != null) row.trackingNumber = 'CR000000000002';
    bind(shipper);
    expect(() => parseGofo(shipper, waybill)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const near of ['GF000000000001', 'CR0000000000001', 'GFUS0000000000001', 'GB0000000000001']) {
      expect(() => normalizeGofoNumber(near)).toThrow(InvalidInputError);
    }
  });

  it('tracks a GFUS waybill and its CR tracking number as one parcel', () => {
    const cr = 'CR000000000001';
    const value = fixture();
    for (const row of [item(value), ...item(value).trackEventList]) if (row.trackingNumber != null) row.trackingNumber = cr;
    bind(value);
    for (const asked of [NUMBER, cr]) {
      expect(parseGofo(value, asked)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    expect(parseGofo(value, cr).canonical_tracking_number).toBe(NUMBER);
    expect(parseGofo(value, NUMBER)).not.toHaveProperty('canonical_tracking_number');
    expect(() => parseGofo(value, 'CR000000000002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const older = structuredClone(value);
    for (const row of [item(older), ...item(older).trackEventList]) if (row.waybillNo != null) row.waybillNo = 'GF0000000000001';
    bind(older);
    expect(() => parseGofo(older, cr)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('suggests GOFO beside DHLink for a DHLink number', () => {
    // Synthetic DHLink number.
    expect(detectCarrierMatch('FC0000000000001').candidates).toEqual(expect.arrayContaining(['dhlink', 'gofo']));
    for (const other of ['FC000000000001', 'FC00000000000001', 'FD0000000000001']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('gofo');
    }
  });

  it('tracks a GFUS waybill and the DHLink number GOFO keeps as its tracking number as one parcel', () => {
    const fc = 'FC0000000000001';
    const value = fixture();
    for (const row of [item(value), ...item(value).trackEventList]) if (row.trackingNumber != null) row.trackingNumber = fc;
    bind(value);
    for (const asked of [NUMBER, fc, fc.toLowerCase()]) {
      expect(parseGofo(value, asked)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    expect(() => parseGofo(value, 'FC0000000000002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const older = structuredClone(value);
    for (const row of [item(older), ...item(older).trackEventList]) if (row.waybillNo != null) row.waybillNo = 'GF0000000000001';
    bind(older);
    expect(() => parseGofo(older, fc)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const near of ['FC000000000001', 'FC00000000000001', 'FCA000000000001']) {
      expect(() => normalizeGofoNumber(near)).toThrow(InvalidInputError);
    }
  });

  it('tracks a GFUS waybill and the MGP number GOFO keeps as its tracking number as one parcel', () => {
    const mgp = 'MGP0000000000001';
    const value = fixture();
    for (const row of [item(value), ...item(value).trackEventList]) if (row.trackingNumber != null) row.trackingNumber = mgp;
    bind(value);
    for (const asked of [NUMBER, mgp, mgp.toLowerCase()]) {
      expect(parseGofo(value, asked)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    expect(() => parseGofo(value, 'MGP0000000000002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const older = structuredClone(value);
    for (const row of [item(older), ...item(older).trackEventList]) if (row.waybillNo != null) row.waybillNo = 'GF0000000000001';
    bind(older);
    expect(() => parseGofo(older, mgp)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const near of ['MGP000000000001', 'MGP00000000000001', 'MG00000000000001']) {
      expect(() => normalizeGofoNumber(near)).toThrow(InvalidInputError);
    }
  });

  it('tracks a YunExpress number GOFO delivers under the same number, and only as that parcel', () => {
    const yt = 'YT0000000000000001';
    const value = fixture();
    for (const row of [item(value), ...item(value).trackEventList]) {
      if (row.waybillNo != null) row.waybillNo = yt;
      if (row.trackingNumber != null) row.trackingNumber = yt;
    }
    bind(value);
    const result = parseGofo(value, 'yt 0000000000000001');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', service_name: expect.any(String) });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    const reference = structuredClone(value); item(reference).trackingNumber = 'YT0000000000000002';
    const waybill = structuredClone(value); item(waybill).waybillNo = NUMBER;
    for (const other of [reference, waybill]) expect(() => parseGofo(other, yt)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // GOFO lists a YunExpress number it does not deliver under another region, which is not absence.
    const unknown = { success: 1, code: 200, data: { success: [], error: { other: [yt], errorCount: 1 } } };
    expect(() => parseGofo(unknown, yt)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const near of ['YT000000000000001', 'YT00000000000000001', 'YU0000000000000001']) expect(() => normalizeGofoNumber(near)).toThrow(InvalidInputError);
  });

  it('requires the observed numeric envelope and exact US absence, keeping reroutes and empty replies uncertain', () => {
    const negative = { success: 1, code: 200, data: { success: [], error: { errorCount: 1, us: [NUMBER] } } };
    expect(() => parseGofo(negative, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const error of [{ errorCount: 0 }, { errorCount: 1, us: [OTHER] }, { errorCount: 1, fr: [NUMBER] }, { errorCount: 1, us: [NUMBER], fr: [OTHER] }]) {
      expect(() => parseGofo({ ...negative, data: { success: [], error } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // GOFO files its US series without a region under `other` when it does not have the number, as it answers made-up ones.
    for (const number of ['GF0000000000001', 'CR000000000001', 'MGP0000000000001']) {
      const absent = (error: Record<string, unknown>) => () => parseGofo({ ...negative, data: { success: [], error } }, number);
      expect(absent({ other: [number], errorCount: 1 })).toThrow(expect.objectContaining({ kind: 'not_found' }));
      for (const error of [{ errorCount: 1, us: [number] }, { errorCount: 1, other: [number], fr: [OTHER] }, { errorCount: 1, other: [OTHER] }]) {
        expect(absent(error)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
      }
    }
    for (const success of [true, '1', 0]) { const value = fixture(); value.success = success; expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' })); }
    // GOFO's own failure code is named; anything else is not.
    expect(() => parseGofo({ ...fixture(), success: 0, code: 500 }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GOFO returned an inconclusive lookup (code 500)' }));
    expect(() => parseGofo({ ...fixture(), success: 0, code: 'x'.repeat(80) }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GOFO returned an inconclusive lookup' }));
    // Its message is shown beside the code, unless it is long or quotes a number.
    expect(() => parseGofo({ ...fixture(), success: 0, code: 20002, msg: ' Too many\nrequests ' }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'rate_limited', message: 'GOFO rate limited the lookup (code 20002): Too many requests' }));
    for (const msg of [`No record for ${NUMBER}`, 'Order 12345 failed', 'x'.repeat(121), 7]) {
      expect(() => parseGofo({ ...fixture(), success: 0, code: 20002, msg }, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GOFO returned an inconclusive lookup (code 20002)' }));
    }
  });

  it('reads the parcel GOFO returns without a scan as listed with no history', () => {
    const listed = expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' });
    const value = JSON.parse(readFileSync(new URL('./fixtures/listed.json', import.meta.url), 'utf8'));
    expect(() => parseGofo(value, 'GFUS00000000000003')).toThrow(listed);
    // Only the parcel of the number asked: another parcel without a scan stays a mismatch.
    expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const canada = structuredClone(value); item(canada).waybillNo = item(canada).trackingNumber = 'GFCA00000000000003'; item(canada).toCountry = 'CA';
    expect(() => parseGofo(canada, 'GFCA00000000000003', GOFO_CANADA)).toThrow(listed);
  });

  it('requires the rate-limit wording as well as its failed envelope and leaves the retry delay unknown', () => {
    for (const [site, number] of [[GOFO_US, NUMBER], [GOFO_CANADA, 'GFCA00000000000001']] as const) {
      for (const msg of ['Rate limit exceeded', 'RATE-LIMITED', 'Too many requests']) {
        expect(() => parseGofo({ success: 0, code: 20002, msg }, number, site))
          .toThrow(expect.objectContaining({ name: 'RateLimitedError', provider: site.provider, kind: 'rate_limited', retryAfterMs: undefined, status: 429 }));
      }
      for (const msg of [`Rate limit for ${number}`, 'Rate limit for order 12345', `Rate limit ${'x'.repeat(121)}`]) {
        expect(() => parseGofo({ success: 0, code: 20002, msg }, number, site))
          .toThrow(expect.objectContaining({ kind: 'rate_limited', message: 'GOFO rate limited the lookup (code 20002)' }));
      }
      for (const value of [{ success: 0, code: 20002 }, { success: 0, code: 20002, msg: 'Service unavailable' },
        { success: 0, code: '20002', msg: 'Rate limit exceeded' }, { success: 0, code: 20003, msg: 'Rate limit exceeded' },
        { success: 0, code: 200, msg: 'Rate limit exceeded' }]) {
        expect(() => parseGofo(value, number, site)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
      }
    }
    const success = fixture(); success.msg = 'Rate limit exceeded';
    expect(parseGofo(success, NUMBER).status).toBe('delivered');
  });

  it('rejects incomplete histories and summaries even when dates or descriptions coincide', () => {
    for (const field of ['processDate', 'processCode', 'processContent', 'processCity', 'processProvince']) {
      const value = fixture(); item(value).lastTrackEvent[field] = 'Different';
      expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const count = fixture(); item(count).trackEventCount--;
    const empty = fixture(); item(empty).trackEventList = []; bind(empty);
    for (const value of [count, empty]) expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const excessive = fixture(); item(excessive).trackEventList = Array(501).fill(item(excessive).trackEventList[0]); bind(excessive);
    expect(() => parseGofo(excessive, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['2026-01-04T12:00:00+99:99', '2026-01-04T12:00:00+14:01', '2026-01-04T12:00:00+12:60', '2026-02-30T12:00:00Z', '2026-01-04T24:00:00Z'])('rejects invalid explicit clock %s', processDate => {
    const value = fixture(); item(value).trackEventList[0].processDate = processDate; bind(value);
    expect(() => parseGofo(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the requested Pacific clocks and expresses each scan in its own zone', () => {
    const value = fixture();
    item(value).trackEventList[0].processTimeZone = 'America/New_York';
    item(value).trackEventList[1].processTimeZone = 'America/Denver';
    item(value).trackEventList[2].processTimeZone = 'PT';
    item(value).trackEventList[3].processTimeZone = 'US/Pacific'; bind(value);
    const result = parseGofo(value, NUMBER);
    expect(result).toMatchObject({ last_update: '2026-01-04T15:00:00-05:00', delivered_at: '2026-01-04T15:00:00-05:00' });
    expect(result.events?.map(event => event.time)).toEqual(['2026-01-04T15:00:00-05:00', '2026-01-04T09:00:00-07:00', '2026-01-03T18:00:00-08:00', '2026-01-01T12:00:00-08:00']);
    const summer = fixture(); Object.assign(item(summer).trackEventList[0], { processDate: '2026-08-10T13:58:30.000-0700', processTimeZone: 'America/Chicago' }); bind(summer);
    expect(parseGofo(summer, NUMBER).delivered_at).toBe('2026-08-10T15:58:30-05:00');
    for (const [processDate, time] of [['2026-11-01T01:30:00.000-0700', '2026-11-01T01:30:00-07:00'], ['2026-11-01T01:30:00.000-0800', '2026-11-01T01:30:00-08:00']]) {
      const repeated = fixture(); item(repeated).trackEventList[1].processDate = processDate;
      expect(parseGofo(repeated, NUMBER).events?.[1]!.time).toBe(time);
    }
    for (const processDate of ['2026-01-04T12:00:00.000-0700', '2026-08-10T16:58:30.000-0400', '2026-01-04T20:00:00Z']) {
      const shifted = fixture(); item(shifted).trackEventList[0].processDate = processDate; bind(shifted);
      expect(() => parseGofo(shifted, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('retains an unresolved newest clock without borrowing an older delivery', () => {
    const value = fixture(); item(value).trackEventList[0].processDate = '2026-01-04T12:00:00.000'; item(value).estimatedArrivalTime = '2026-01-08'; bind(value);
    const result = parseGofo(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-04T12:00:00', expected_delivery: null });
    expect(result.events?.[0]).not.toHaveProperty('time'); expect(result).not.toHaveProperty('delivered_at');
    item(value).trackEventList[0].processDate = 'Jan 4'; bind(value);
    expect(parseGofo(value, NUMBER).events?.[0]).toMatchObject({ provider_time_text: 'Jan 4' });
    item(value).trackEventList.shift(); bind(value);
    expect(parseGofo(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-01-08' });
  });

  it("keeps GOFO's estimated delivery date until the parcel is delivered, as a date", () => {
    const active = fixture(); item(active).trackEventList.shift(); bind(active);
    const estimate = (value: unknown) => { item(active).estimatedArrivalTime = value; return parseGofo(active, NUMBER).expected_delivery; };
    expect(estimate('2026-01-08')).toBe('2026-01-08');
    expect(estimate('2026-01-08 23:59:59')).toBe('2026-01-08');
    expect(estimate('2026-01-08T00:00:00.000-0800')).toBe('2026-01-08');
    for (const value of [null, undefined, '', 'Jan 8', '2026-02-30', 1767830400000]) expect(estimate(value)).toBeNull();
    const delivered = fixture(); item(delivered).estimatedArrivalTime = '2026-01-08';
    expect(parseGofo(delivered, NUMBER)).toMatchObject({ status: 'delivered', expected_delivery: null });
  });

  it('maps every code in the status catalogue, including the hub departure and line-haul codes', () => {
    const catalogue = JSON.parse(readFileSync(new URL('./statuses.json', import.meta.url), 'utf8')) as { entries: { code: string; wording: string; stage: string }[] };
    for (const entry of catalogue.entries) expect(gofoStatus(entry.code, entry.wording)?.stage).toBe(entry.stage);
    // A round that ended without the parcel delivered, which GOFO's summary keeps in Transit.
    expect(statusMapAnswer({ carrier: 'gofo', providerCode: '306', description: 'delivery not completed.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The address held for details, after a failed attempt for that reason as on a hub's arrival.
    expect(statusMapAnswer({ carrier: 'gofo', providerCode: '601', description: 'incorrect/insufficient address, additional details required for delivery.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    const value = fixture();
    item(value).trackEventList.unshift({ ...item(value).trackEventList.at(-1), processCode: '412', processContent: 'In Transit to Next Facility' });
    item(value).trackEventList.splice(1, item(value).trackEventList.length - 2);
    bind(value);
    expect(parseGofo(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In Transit to Next Facility' });
  });

  it("reads the origin hub's arrival as GOFO's acceptance and later hub arrivals as transit", () => {
    const value = fixture();
    item(value).trackEventList.unshift({ ...item(value).trackEventList.at(-1), processCode: '202', processContent: 'Arrived at GOFO Regional Origin Hub' });
    item(value).trackEventList.splice(1, item(value).trackEventList.length - 2);
    bind(value);
    expect(parseGofo(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(parseGofo(value, NUMBER).events?.[0]).toMatchObject({ provider_code: '202', stage: 'accepted' });
    expect(gofoStatus('202', 'Arrived at GOFO Regional Hub')?.stage).toBe('in_transit');
    expect(gofoStatus('203', 'Arrived at GOFO Regional Origin Hub')?.stage).toBe('in_transit');
  });

  it('reads the hubs after a return began as the way back, and a round before the parcel sets off as the recipient\'s', () => {
    const scan = (processCode: string, processContent: string, processCity = 'Example City') => ({ processCode, processContent, processCity,
      processDate: '2026-01-05T12:00:00.000-0800', processProvince: 'EX' });
    // Newest first, as GOFO lists them, in place of the fixture's delivery.
    const history = (...scans: object[]) => {
      const value = fixture();
      item(value).trackEventList.splice(0, 1, ...scans); item(value).estimatedArrivalTime = '2026-01-08'; bind(value);
      return withReturnStates(parseGofo(value, NUMBER));
    };
    const initiated = scan('602', 'Return Initiated');
    const booked = scan('614', 'Return to Sender Processed');
    const hub = scan('202', 'Arrived at GOFO Regional Hub', 'Other City');
    const back = history(scan('810', 'In Transit to Next Facility', ''), hub, scan('818', 'In Transit, Return in Progress', ''), booked, initiated);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(back.events!.map(({ stage }) => stage)).toEqual(['exception', 'exception', 'exception', 'exception', 'exception', 'out_for_delivery', 'in_transit', 'registered']);
    expect(back.events!.slice(0, 5).every((event) => event.return_state === 'under_way')).toBe(true);
    // The delivery that ends it is the sender's, whether or not GOFO booked the return first.
    expect(history(scan('205', 'Delivered', 'Other City'), hub, initiated)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    // A corrected address, or another round, gives the parcel to its recipient after all.
    expect(history(scan('200', 'Loaded on Vehicle'), scan('225', 'Address Corrected.'), initiated)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-08' });
    const [round, corrected, taken] = [scan('208', 'Out for Delivery', 'Station City'), scan('225', 'Address Corrected.', ''), scan('205', 'Delivered')];
    // The station can be in another town than the recipient, and hubs can pass a parcel on before the round.
    for (const scans of [[scan('208', 'Out for Delivery')], [round], [round, corrected], [round, hub], [round, corrected, booked], []]) {
      expect(history(taken, ...scans, initiated)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    // Once the return is booked a round is the sender's, and once it is under way so is a corrected address.
    const underWay = scan('818', 'In Transit, Return in Progress', '');
    for (const scans of [[round, booked], [round, underWay], [round, hub, corrected, underWay, booked]]) {
      expect(history(taken, ...scans, initiated)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    }
    // A copy that keeps GOFO's words and not its codes starts the way back too.
    expect(statusMap.startsReturn!(null, 'return to sender processed')).toBe(true);
    expect(statusMap.startsReturn!(null, 'package returned to gofo facility')).toBe(false);
    expect(statusMap.startsReturn!('209', 'package returned to gofo facility')).toBe(false);
  });

  it("reads GOFO's Transit summary for a newest scan whose code the map does not know, and no other summary", () => {
    const value = fixture();
    item(value).status = 'Transit';
    item(value).trackEventList.unshift({ ...item(value).trackEventList.at(-1), processCode: '999', processContent: 'Held at GOFO Facility' });
    item(value).trackEventList.splice(1, item(value).trackEventList.length - 2);
    bind(value);
    const result = parseGofo(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Held at GOFO Facility' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
    // A known code stands over the summary, and the other summaries say nothing yet.
    expect(gofoSummaryStatus('Transit')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    for (const summary of ['Processing', 'Delivered', 'Alert', 'Returned', 'transit', null]) expect(gofoSummaryStatus(summary)).toBeUndefined();
    item(value).status = 'Returned';
    expect(parseGofo(value, NUMBER)).toMatchObject({ status: 'unknown' });
  });

  it('requires affirmative delivered wording and preserves unknown scans, equal clocks and provider order', () => {
    const negative = fixture(); item(negative).trackEventList[0].processContent = 'Not delivered'; bind(negative);
    expect(() => parseGofo(negative, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const value = fixture(); item(value).trackEventList.unshift({ ...item(value).trackEventList[0], processCode: '__proto__', processContent: 'Awaiting review' }); bind(value);
    expect(parseGofo(value, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Awaiting review' });
    expect(parseGofo(value, NUMBER).events?.[1]).toMatchObject({ description: 'Delivered, Door/Yard. PRIVATE_SYNTHETIC_DETAIL', stage: 'delivered' });
    expect(gofoStatus('__proto__')).toBeUndefined();
    item(value).trackEventList.push(item(value).trackEventList[0]); bind(value);
    expect(parseGofo(value, NUMBER).events).toHaveLength(5);
    for (let i = 0; i < 110; i++) item(value).trackEventList.push({ ...item(value).trackEventList[0], processCity: `Example ${i}` }); bind(value);
    expect(parseGofo(value, NUMBER).events).toHaveLength(100);
  });
});

describe('GOFO direct retrieval', () => {
  it('preserves a JSON throttle through tracking, HTTP recognition, telemetry and the public failure hint', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 20002, success: 0, msg: 'Rate limit exceeded' }));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const environment = { fetcher, recorder, trawl: null, browserExecutablePath: null, env: {} };
    const instance = adapter(environment);
    await expect(instance.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    const registry = new AdapterRegistry({ carriers: { gofo: 'gofo' }, factories: { gofo: adapter } }, environment);
    await expect(createTracker({ registry, providers: [] }).track({ number: NUMBER, carrier: 'gofo' }))
      .rejects.toMatchObject({ hint: { kind: 'rate_limited' }, attempts: [{ source: 'gofo', kind: 'rate_limited' }] });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(recorder.step.mock.calls).toHaveLength(3);
    expect(recorder.lookup.mock.calls).toHaveLength(3);
    for (const [record] of [...recorder.step.mock.calls, ...recorder.lookup.mock.calls]) {
      expect(record).toMatchObject({ outcome: 'rate_limited', errorType: 'RateLimitedError' });
    }
  });

  it('uses one fresh anonymous US POST and passes the request signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await instance.track({ number: 'gfus-00000000 000001' }); await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe('https://www.gofo.com/us/cnee-api/consignee/track/query/page');
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
      expect(JSON.parse(String(init?.body))).toEqual({ numberList: [NUMBER] });
      const headers = new Headers(init?.headers); expect(headers.get('User-Time-Zone')).toBe('America/Los_Angeles');
      expect(headers.has('Cookie') || headers.has('Authorization')).toBe(false); expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(normalizeGofoNumber('gfus00000000000001')).toBe(NUMBER);
  });
  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new GofoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind }); expect(fetcher).toHaveBeenCalledOnce();
  });
  it('recognizes a waybill GOFO answers, and none on its explicit US error list or of another region', async () => {
    const environment = (fetcher: typeof fetch) => ({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const known = adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())))));
    expect(await known.recognize!(NUMBER)).toMatchObject({ known: true, lastActivityAt: expect.any(String) });
    const negative = { success: 1, code: 200, data: { success: [], error: { errorCount: 1, us: [NUMBER] } } };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(negative)));
    const unknown = adapter(environment(fetcher));
    expect(await unknown.recognize!(NUMBER)).toEqual({ known: false });
    expect(await unknown.recognize!('GFFR00000000000019')).toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('rejects invalid input, cancellation, oversized and malformed responses within a fractional budget', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new GofoTracker({ fetcher: unused }).fetch(`${NUMBER}&other=1`)).rejects.toThrow(InvalidInputError);
    await expect(new GofoTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow(); expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => { await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true })); init?.signal?.throwIfAborted(); return new Response('{}'); });
    await expect(new GofoTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001))); await expect(new GofoTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Failure</html>')); await expect(new GofoTracker({ fetcher: malformed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
