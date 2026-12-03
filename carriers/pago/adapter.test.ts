import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizePagoNumber, PAGO_LOOKUP, PAGO_PAGE, PagoTracker, parsePagoReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The synthetic parcel of found.json, and the invented number the service answered not-found.json for.
const NUMBER = 'PG1000000001';
const UNKNOWN = 'PG1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (time: string, description: string, location = '', status = '') => ({ time, location, description, status });
const answer = (events: unknown[], fields: Record<string, unknown> = {}) =>
  JSON.stringify({ number: NUMBER, state: 'found', shipmentStatus: 'unknown', events, ...fields });

describe('PAGO Logistics replies', () => {
  it('reads the events newest first on the clocks they state, delivered when the reply says so', () => {
    const result = parsePagoReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, local_time, description, location }) => [time ?? local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Delivered, front door', 'Los Angeles, CA, US'],
      ['2026-03-10T08:05:00-07:00', 'Out for delivery', 'Los Angeles, CA, US'],
      ['2026-03-04T22:10:00', 'Departed from origin airport', 'Shenzhen'],
      ['2026-03-02T09:30:00', 'Shipment information received', null],
    ]);
    expect(result.events![1]).not.toHaveProperty('local_time');
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, front door', last_update: null, last_update_local: '2026-03-11T14:20:00' });
  });

  it('stages a parcel the reply does not call delivered by its rows', () => {
    const rows = [row('2026-03-04 22:10', 'Departed from origin airport', 'Shenzhen'), row('2026-03-05T08:00:00Z', '', '', 'Out for delivery')];
    expect(parsePagoReply(answer(rows), NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'Out for delivery', last_update: '2026-03-05T08:00:00Z' });
  });

  it('reads the not-found answer as not found and another number as inconclusive', () => {
    expect(() => parsePagoReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePagoReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a found parcel without dated rows as without history, and other replies as schema errors', () => {
    for (const body of [answer([]), answer([row('', 'Order created')])]) {
      expect(() => parsePagoReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', '{"error":"invalid_number"}', answer([], { state: 'pending' }), answer([], { events: {} }),
      answer([{ time: '2026-03-04 22:10', description: 'Departed' }]), answer([row('soon', 'Delivered')]), answer([row('2026-02-30 10:00', 'Delivered')])]) {
      expect(() => parsePagoReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and . _ / - with a digit', () => {
    expect(normalizePagoNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    expect(normalizePagoNumber('PG-2026/001.A_1')).toBe('PG-2026/001.A_1');
    for (const other of ['PG12', 'PAGOLOGISTICS', '-PG1234567', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizePagoNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['PAGO Logistics', 'PAGO International Logistics', '派格国际物流', '派格物流']) expect(carrierIdFromName(name), name).toBe('pago');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('pago');
  });
});

describe('PAGO Logistics tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('content-type'), headers.get('referer')])
        .toEqual([PAGO_LOOKUP, 'POST', JSON.stringify({ number }), 'application/json', PAGO_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new PagoTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the form does and reads its answers', async () => {
    expect(PAGO_LOOKUP).toBe('https://www.szpago.com/api/tracking');
    await expect(tracker(NUMBER, json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(UNKNOWN, json(missing)).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(UNKNOWN, json(missing));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads refused, blocked, limited and moved answers', async () => {
    await expect(tracker(NUMBER, json('{"error":"invalid_number"}', 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(tracker(NUMBER, json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(NUMBER, json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(NUMBER, json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
