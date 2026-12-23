import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeShipxNumber, parseShipxReply, SHIPX_CODES, SHIPX_PAGE, shipxLookup, ShipxTracker } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'LT141292867SG';
const json = (body: string, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...statuses: unknown[]) => JSON.stringify({ countryCode: null, statuses });
const row = (statusCode: string, updatedDate: unknown, location: string | null = null) => ({ statusCode, updatedDate, location });

describe('ShipX replies', () => {
  it('reads the rows newest first on their wall clocks, with the partner’s wording and the country they name', () => {
    const result = parseShipxReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location, provider_code, stage])).toEqual([
      ['2026-04-18T10:27:00', 'Product Delivered', 'DE', 'SHIPMENT_DELIVERED', 'delivered'],
      ['2026-04-18T09:46:00', 'Send item out for physical delivery', 'DE', 'SHIPMENT_OUT_FOR_DELIVERY', 'out_for_delivery'],
      ['2026-04-17T00:55:00', 'Receive item at sorting centre', 'DE', 'SHIPMENT_IN_TRANSIT', 'in_transit'],
      ['2026-04-16T06:15:00', 'Arrival at Destination Post', 'DE', 'SHIPMENT_RECEIVERED_AT_DESTINATION', 'in_transit'],
      ['2026-04-07T10:23:21', 'Despatched to overseas', 'DE', 'SHIPMENT_IN_TRANSIT', 'in_transit'],
      ['2026-04-01T15:47:03', 'The shipment has left the ShipX origin facility.', 'VN', 'SHIPMENT_LEFT_SGLINK_ORIGIN_FACILITY', 'in_transit'],
      ['2026-04-01T08:37:20', 'The shipment is being processed at the hub.', 'VN', 'SHIPMENT_PROCESSING_AT_HUB', 'in_transit'],
      ['2026-04-01T08:33:14', 'The shipment has been picked up.', 'VN', 'SHIPMENT_PICKED_UP', 'accepted'],
      ['2026-04-01T04:34:48', 'The shipment has been generated.', 'VN', 'SHIPMENT_GENERATED', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Product Delivered', last_update: null, last_update_local: '2026-04-18T10:27:00', expected_delivery: null,
      destination_country: 'DE' });
  });

  it('reads a clock with an offset as an instant, and stages a code the page does not name by its wording', () => {
    const result = parseShipxReply(answer(row('SHIPMENT_OUT_FOR_DELIVERY', '2026-04-18T09:46:00+02:00', 'Out for delivery'),
      row('SHIPMENT_HOLD_FOR_INSPECTION', '2026-04-18T08:00:00Z'), row('SHIPMENT_IN_TRANSIT', '2026-04-17T10:00:00', null)), NUMBER);
    expect(result.events!.map(({ time, local_time, description, location, stage }) => [time ?? null, local_time ?? null, description, location ?? null, stage ?? null]))
      .toEqual([
        ['2026-04-18T09:46:00+02:00', null, 'Out for delivery', null, 'out_for_delivery'],
        ['2026-04-18T08:00:00Z', null, 'SHIPMENT_HOLD_FOR_INSPECTION', null, null],
        [null, '2026-04-17T10:00:00', 'The shipment is in transit.', null, 'in_transit'],
      ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: '2026-04-18T09:46:00+02:00' });
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads a shipment back from abroad as an exception until its sender has it', () => {
    const back = [row('SHIPMENT_RETUNRED_FROM_OVERSEAS', '2026-04-20T09:46:00'), row('SHIPMENT_DELIVERY_UNSUCCESSFUL', '2026-04-18T09:46:00')];
    expect(parseShipxReply(answer(...back), NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception',
      events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'failed_attempt' }] });
    expect(parseShipxReply(answer(row('SHIPMERNT_RETURNED_TO_SENDER', '2026-04-22T09:46:00'), ...back), NUMBER)).toMatchObject({ current_stage: 'returned' });
  });

  it('reads only the route’s 404 error as not found, other errors and failures as inconclusive', () => {
    expect(() => parseShipxReply(missing, NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const [body, status] of [[missing, 200], [missing, 500], [JSON.stringify({ errors: ['Something went wrong.'] }), 404],
      [JSON.stringify({ errors: ['Failed to fetch tracking information.', 'Upstream timeout.'] }), 404], [answer(), 404]] as const) {
      expect(() => parseShipxReply(body, NUMBER, status), `${status} ${body}`).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an answer without rows as without history, and other replies as schema errors', () => {
    expect(() => parseShipxReply(answer(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '[]', JSON.stringify({ errors: 'x' }), JSON.stringify({ statuses: {} }), answer('x'),
      answer(row('SHIPMENT_DELIVERED', 'soon')), answer(row('SHIPMENT_DELIVERED', '2026-02-30T10:00:00'))]) {
      expect(() => parseShipxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('records the page’s names and stages of its codes', () => {
    expect(statuses.entries.map(({ code, wording, stage }) => [code, wording, stage]))
      .toEqual([...SHIPX_CODES].map(([code, { label, stage }]) => [code, label, stage]));
  });

  it('takes 5 to 50 letters, digits and hyphens with a digit', () => {
    expect(normalizeShipxNumber(` ${NUMBER.toLowerCase().replace('867', ' 867')} `)).toBe(NUMBER);
    for (const other of ['SX12', 'SHIPXORDER', `${NUMBER},${NUMBER}`, '1'.repeat(51), 'SX/123456']) {
      expect(() => normalizeShipxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the platform’s names and claims no shape', () => {
    for (const name of ['ShipX', 'SG LINK', 'SGLINK', 'ShipX Asia']) expect(carrierIdFromName(name), name).toBe('shipx-asia');
    for (const number of [NUMBER, 'SX1000000001', 'SX458291074VN']) expect(detectCarrierMatch(number).candidates ?? []).not.toContain('shipx-asia');
  });
});

describe('ShipX tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer'), init?.method]).toEqual([shipxLookup(NUMBER), SHIPX_PAGE, 'GET']);
      return reply();
    });
    return { fetcher, tracker: new ShipxTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the route the page asks and reads its answers', async () => {
    expect(shipxLookup(NUMBER)).toBe(`https://shipx.asia/api/track/${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 404));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, failed and moved answers', async () => {
    await expect(tracker(json('<html><title>Vercel Security Checkpoint</title></html>', 429, { 'Content-Type': 'text/html' })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('', 403, { 'x-vercel-mitigated': 'challenge' })).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json(missing, 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html><title>404: This page could not be found.</title></html>', 404, { 'Content-Type': 'text/html' })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
