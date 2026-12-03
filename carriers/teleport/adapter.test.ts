import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeTeleportNumber, parseTeleportReply, TELEPORT_CODES, TELEPORT_LOOKUP, TELEPORT_ORIGIN, TeleportTracker,
  teleportRowKey } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'TNTZ00000000000042MY';
const json = (body: string, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...status_histories: unknown[]) => JSON.stringify({ data: [{ tracking_number: NUMBER, origin: { country_code: null },
  destination: { country_code: null }, status_histories }] });
const row = (status_code: string, status_at: unknown, standard_remarks = '', event_location = 'Sepang Hub') =>
  ({ status_code, standard_remarks, status_at, hub: { event_location } });

describe('Teleport replies', () => {
  it('reads the rows in the reply’s order, named as the page names them, on their wall clocks', () => {
    const result = parseTeleportReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location ?? null, provider_code, stage ?? null])).toEqual([
      ['2026-03-06T15:12:00', 'Shipment delivered', null, 'OK', 'delivered'],
      ['2026-03-06T09:05:00', 'With driver', null, 'WC', 'out_for_delivery'],
      ['2026-03-05T17:40:00', 'Shipment delivery attempt failed: no receiver', null, 'FO-NOT-HOME', 'failed_attempt'],
      ['2026-03-05T09:30:00', 'With driver', null, 'WC', 'out_for_delivery'],
      ['2026-03-05T02:18:00', 'Shipment arrived at Shah Alam Delivery Hub processing centre', 'Shah Alam Delivery Hub', 'AF', 'in_transit'],
      ['2026-03-04T22:47:00', 'XS: Sorting completed', null, 'XS-SORTING-COMPLETED', 'in_transit'],
      ['2026-03-04T16:01:00', 'Shipment import customs clearance completed', null, 'CC-IMPORTS', 'in_transit'],
      ['2026-03-04T11:35:00', 'Shipment arrived at destination airport', null, 'CL', 'in_transit'],
      ['2026-03-03T20:10:00', 'Shipment arrived at origin airport for overseas shipment processing', null, 'AP', 'in_transit'],
      ['2026-03-03T08:42:00', 'Shipment arrived at origin Shenzhen Processing Centre processing centre', 'Shenzhen Processing Centre', 'FA', 'in_transit'],
      ['2026-03-02T16:25:00', 'Shipment picked up', null, 'PU', 'accepted'],
      ['2026-03-02T10:03:00', 'Shipment information received', null, 'OC', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment delivered', last_update: null, last_update_local: '2026-03-06T15:12:00', expected_delivery: null,
      destination_country: 'MY' });
    expect(JSON.stringify(result)).not.toMatch(/proof|example\.invalid|"CN"/);
  });

  it('reads a clock with an offset or in milliseconds as an instant, and stages a row the mapping lacks by its wording', () => {
    const result = parseTeleportReply(answer(row('DX', '2026-03-06T01:05:00Z', 'Out for delivery'), row('AF', Date.UTC(2026, 2, 5, 18, 18)),
      row('PU', '2026-03-04 16:25')), NUMBER);
    expect(result.events!.map(({ time, local_time, description, stage, stage_source }) => [time ?? null, local_time ?? null, description, stage ?? null, stage_source ?? null]))
      .toEqual([
        ['2026-03-06T01:05:00Z', null, 'DX: Out for delivery', 'out_for_delivery', expect.any(String)],
        ['2026-03-05T18:18:00Z', null, 'Shipment arrived at Sepang Hub processing centre', 'in_transit', 'carrier_map'],
        [null, '2026-03-04T16:25:00', 'Shipment picked up', 'accepted', 'carrier_map'],
      ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: '2026-03-06T01:05:00Z' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads only an empty list as not found, another number and refusals as inconclusive', () => {
    expect(() => parseTeleportReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ data: [{ tracking_number: 'TNTZ00000000000043MY', status_histories: [row('OK', '2026-03-06T15:12:00')] }] }),
      JSON.stringify({ error: [{ code: 'WC_0001', title: 'Invalid Request' }] })]) {
      expect(() => parseTeleportReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseTeleportReply(answer(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTeleportReply(answer({ status_code: '', status_at: null }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ data: {} }), JSON.stringify({ data: [{}] }),
      JSON.stringify({ data: [{ tracking_number: NUMBER, status_histories: {} }] }), answer('x'), answer(row('OK', 'today')),
      answer(row('OK', '2026-02-30T10:00:00'))]) {
      expect(() => parseTeleportReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keys rows as the page does and records the page’s names and stages', () => {
    expect([teleportRowKey(' ok ', ''), teleportRowKey('FO', 'Not  home'), teleportRowKey('FP', 'Bad address - (FM)')]).toEqual(['OK', 'FO-NOT-HOME', 'FP-BAD-ADDRESS-(FM)']);
    const rows = [...TELEPORT_CODES.keys()].map((key) => {
      const [code, ...remarks] = key.split('-');
      return row(code!, '2026-03-01T10:00:00', remarks.join('-'), '…');
    });
    const read = parseTeleportReply(answer(...rows), NUMBER).events!;
    expect(read.map(({ provider_code, description, stage }) => [provider_code, description, stage]))
      .toEqual(statuses.entries.map(({ code, wording, stage }) => [code, wording, stage]));
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeTeleportNumber(` ${NUMBER.toLowerCase().replace('0042', ' 0042')} `)).toBe(NUMBER);
    for (const other of ['TNX1', 'TELEPORT', `${NUMBER},${NUMBER}`, '1'.repeat(41), 'TNX/12345678MY']) {
      expect(() => normalizeTeleportNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the carrier’s names and claims no shape', () => {
    for (const name of ['Teleport', 'Teleport Next Day', 'Teleport Platforms Sdn Bhd']) expect(carrierIdFromName(name), name).toBe('teleport');
    for (const number of [NUMBER, 'TNX12345678MY']) expect(detectCarrierMatch(number).candidates ?? []).not.toContain('teleport');
  });
});

describe('Teleport tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('origin'), headers.get('content-language'), headers.get('content-type')])
        .toEqual([TELEPORT_LOOKUP, 'POST', JSON.stringify({ tracking_numbers: [NUMBER] }), TELEPORT_ORIGIN, 'en', 'application/json']);
      return reply();
    });
    return { fetcher, tracker: new TeleportTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads the answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, refused and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403, { 'Content-Type': 'text/html' })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('Invalid CORS request', 403, { 'Content-Type': 'text/plain' })).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json(missing, 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(() => new Response(null, { status: 301, headers: { Location: 'https://www.teleport.asia/' } })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
