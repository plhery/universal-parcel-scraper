import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { carrierTrackingNumber } from '../../core/detection/normalize.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, KHAZENLY_PAGE, khazenlyLookup, khazenlyStage, KhazenlyTracker, normalizeKhazenlyNumber, parseKhazenlyReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The public sample the found reply answers.
const SAMPLE = 'KH-HBA-08997921';
const NUMBER = 'KH-ABC-01000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (timeline: unknown, order: unknown = { Name: NUMBER }) => JSON.stringify({ data: { showCourierDetails: false, timeline, order } });
const row = (Order_Status__c: string, Order_Status_Date__c: unknown) => ({ Name: 'OST-1', Order_Status__c, Order_Status_Date__c, Note__c: 'Courier note-' });

describe('Khazenly replies', () => {
  it('reads a return’s rows newest first as the page names them, staged by the page’s statuses', () => {
    const result = parseKhazenlyReply(found, 'khhba08997921');
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage ?? null])).toEqual([
      ['2026-11-08T14:49:00Z', 'Return Completed', 'returned'],
      ['2026-11-08T09:29:42Z', 'Return Receiving In Progress', 'returned'],
      ['2026-11-07T16:54:06Z', 'Order In Progress', null],
      ['2026-11-07T10:14:28Z', 'In-transit to Fulfilment Center', 'in_transit'],
      ['2026-11-06T22:19:15Z', 'Order In Progress', null],
      ['2026-11-06T20:31:07Z', 'Return Picked Up', 'accepted'],
      ['2026-11-05T13:15:00Z', 'Ready for Pickup', 'registered'],
      ['2026-11-05T12:34:30Z', 'New Return', 'registered'],
    ]);
    expect(result).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map', last_status_text: 'Return Completed',
      last_update: '2026-11-08T14:49:00Z', expected_delivery: null });
    // Neither the rows' notes nor the shop's order number are read, nor the shop of a return, which goes to it.
    expect(JSON.stringify(result)).not.toMatch(/Delivered-|HBA"|31876/);
  });

  it('stages the page’s statuses, passes over the steps that move nothing and reads the rest by the shared wording rules', () => {
    const result = parseKhazenlyReply(answer([row('Contact Success Manager', '2026-03-11T10:00:00.000+0000'),
      row('Out for Delivery', '2026-03-11T08:00:00.000+0000'), row('Out for Delivery', '2026-03-11T08:00:00.000+0000'),
      row('Order Collected from Fulfilment Center', '2026-03-10T08:00:00.000+0200')]), NUMBER);
    expect(result.events!.map(({ description }) => description)).toEqual(['Order In Progress', 'Out for Delivery', 'Order Collected from Fulfilment Center']);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Order In Progress' });
    expect(parseKhazenlyReply(answer([row('Order Delivered', '2026-03-11T10:00:00Z')],
      { Name: NUMBER, Account__r: { Account_Business_Name__c: 'Example Shop' } }), NUMBER).sender_name).toBe('Example Shop');
    expect(parseKhazenlyReply(answer([row('Shipment delivered to the customer', '2026-03-11T10:00:00Z')]), NUMBER))
      .toMatchObject({ status: 'delivered' });
    expect([khazenlyStage('order delivered'), khazenlyStage('Order Rescheduled'), khazenlyStage('Anything else')]).toEqual(['delivered', null, undefined]);
  });

  it('reads the service’s refusals as not found, other failures and other orders as inconclusive', async () => {
    const tracker = new KhazenlyTracker({ fetcher: vi.fn<typeof fetch>(async () => json(missing, 500)()), recorder: NOOP_RECORDER });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    for (const body of ['"Invalid reference number"', '"Request failed with status code 404"']) {
      await expect(new KhazenlyTracker({ fetcher: async () => json(body, 500)() }).fetch(NUMBER), body).rejects.toMatchObject({ kind: 'not_found' });
    }
    for (const body of ['"Request failed with status code 401"', '"Cannot read properties of undefined (reading \'split\')"', '<html></html>']) {
      await expect(new KhazenlyTracker({ fetcher: async () => json(body, 500)() }).fetch(NUMBER), body).rejects.toMatchObject({ kind: 'transport' });
    }
    expect(() => parseKhazenlyReply(answer([row('Order Delivered', '2026-03-11T10:00:00Z')], { Name: 'KH-ABC-01000002' }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads an order without rows as without history, and other replies as schema errors', () => {
    expect(() => parseKhazenlyReply(answer([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '"Request failed with status code 404"', JSON.stringify({ data: null }), answer({}), answer(['x']),
      answer([row('Order Delivered', '2026-03-11 10:00:00')]), answer([row('Order Delivered', 'soon')]), answer([], 'x')]) {
      expect(() => parseKhazenlyReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes KH, a shop code and digits, putting back the hyphens the library’s form drops', () => {
    expect(normalizeKhazenlyNumber(` ${SAMPLE.toLowerCase()} `)).toBe(SAMPLE);
    expect(normalizeKhazenlyNumber(carrierTrackingNumber(SAMPLE, 'khazenly'))).toBe(SAMPLE);
    expect(normalizeKhazenlyNumber('KH-A1B-0123')).toBe('KH-A1B-0123');
    for (const other of ['KH1000000001', 'KH-HBA', 'HBA-08997921', `${SAMPLE},${SAMPLE}`, 'KH-HBA-123', 'KHA1B0123']) {
      expect(() => normalizeKhazenlyNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('Khazenly')).toBe('khazenly');
    expect(detectCarrierMatch(SAMPLE).candidates ?? []).not.toContain('khazenly');
  });
});

describe('Khazenly tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([khazenlyLookup(number), KHAZENLY_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new KhazenlyTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(khazenlyLookup(SAMPLE)).toBe(`https://tracking-api.khazenly.com/api/v1/tracking/?referenceNumber=${SAMPLE}`);
    await expect(tracker(json(found), SAMPLE).tracker.fetch('KHHBA08997921')).resolves.toMatchObject({ current_stage: 'returned' });
    await expect(tracker(json(missing, 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 500));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
