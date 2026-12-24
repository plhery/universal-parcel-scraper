import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, FREJA_CODES, FREJA_LOOKUPS, FREJA_PAGE, frejaRequest, FrejaTracker, isFrejaSscc, normalizeFrejaNumber, parseFrejaReply } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missingId = fixture('not-found-transport-id.json');
const missingSscc = fixture('not-found-sscc.json');
const NUMBER = '373500000000000017';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const shipment = (statuslogs: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ success: true,
  response: { eTAInactive: 'NO', lastETADate: 20260309, pickupCity: 'MALMÖ', pickupCountryCode: 'SE', deliveryCity: 'SKIVE',
    deliveryCountryCode: 'DK', statuslogs, ...extra } });
const row = (statusCode: unknown, date: unknown, time: unknown, location: unknown = '') => ({ statusCode, date, time, location });

describe('FREJA replies', () => {
  it('reads the rows the page draws, under its names and on their wall clocks, newest first', () => {
    const result = parseFrejaReply(found, NUMBER);
    expect(typeof result).toBe('object');
    const { events, ...summary } = result as Exclude<typeof result, string>;
    expect(events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location ?? null, provider_code, stage]))
      .toEqual([
        ['2026-03-06T08:12:40', 'POD archived', null, '12', 'delivered'],
        ['2026-03-05T13:45:00', 'Consignment delivered', 'SKIVE, DK', '21', 'delivered'],
        ['2026-03-04T22:10:05', 'Scanned out of terminal', 'HELSINGBORG', '54', 'in_transit'],
        ['2026-03-04T17:02:31', 'Scanned into terminal', 'HELSINGBORG', '1', 'in_transit'],
        ['2026-03-03T14:20:53', 'Consignment picked up', 'MALMÖ, SE', '505', 'accepted'],
        ['2026-03-02T19:13:36', 'Consignment created', null, '0', 'registered'],
      ]);
    expect(events!.every((event) => event.time === undefined)).toBe(true);
    expect(summary).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'POD archived',
      last_update: null, last_update_local: '2026-03-06T08:12:40', expected_delivery: null, sender_name: 'Example Sender AB',
      receiver_name: 'Example Receiver A/S', receiver_address: '7800 SKIVE', destination_country: 'DK', weight_kg: 120, signed_by: 'Example Signer' });
    expect(viewerText(result as Exclude<typeof result, string>)).not.toMatch(/Example (?:Receiver|Signer)|7800/);
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE-REF|21000/);
  });

  it('names a signer only once delivered, and reads no weight from a zero', () => {
    const signed = { ...row('21', '2026-03-05', '13:45'), personToSign: 'Example Signer' };
    expect(parseFrejaReply(shipment([signed], { grossWeight: 0 }), NUMBER)).toMatchObject({ signed_by: 'Example Signer' });
    expect(parseFrejaReply(shipment([signed], { grossWeight: 0 }), NUMBER)).not.toHaveProperty('weight_kg');
    expect(parseFrejaReply(shipment([row('54', '2026-03-06', '08:00', 'SKIVE'), signed]), NUMBER)).not.toHaveProperty('signed_by');
  });

  it('gives the estimated day the page shows until delivery', () => {
    expect(parseFrejaReply(shipment([row('54', '2026-03-04', '22:10', 'SKIVE'), row(0, '2026-03-02', '19:13:36')]), NUMBER))
      .toMatchObject({ status: 'in_transit', last_status_text: 'Scanned out of terminal', last_update_local: '2026-03-04T22:10:00', expected_delivery: '2026-03-09' });
    expect(parseFrejaReply(shipment([row('0', '2026-03-02', '19:13:36')], { eTAInactive: 'YES' }), NUMBER)).toMatchObject({ expected_delivery: null });
    expect(parseFrejaReply(shipment([row('0', '2026-03-02', '19:13:36')], { lastETADate: 0 }), NUMBER)).toMatchObject({ expected_delivery: null });
  });

  it('reads each lookup’s own answer for a number it does not hold as not found, and other refusals as refused', () => {
    expect(parseFrejaReply(missingId, NUMBER)).toBe('not_found');
    expect(parseFrejaReply(missingSscc, NUMBER)).toBe('not_found');
    for (const errors of [[], [{ text: 'Err002: Service unavailable' }], [{ text: 'Err001: TrackingId not found' }, { text: 'Err009: timeout' }]]) {
      expect(parseFrejaReply(JSON.stringify({ success: false, response: {}, errors }), NUMBER), JSON.stringify(errors)).toBe('refused');
    }
  });

  it('reads a shipment without a row the page draws as without history, and other replies as schema errors', () => {
    for (const rows of [[], [row('60', '2026-03-02', '10:00')], [row('95', '2026-03-02', '10:00', 'undefined')]]) {
      expect(() => parseFrejaReply(shipment(rows), NUMBER), JSON.stringify(rows)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ success: 'true' }), JSON.stringify({ success: true, response: [] }),
      shipment({} as unknown[]), shipment(['x']), shipment([row('21', '2026-02-30', '10:00')]), shipment([row('21', '2026-03-02', 'soon')])]) {
      expect(() => parseFrejaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('records the codes the page names, with their stages', () => {
    expect(statuses.entries.map(({ code, wording, stage }) => [code, wording, stage]))
      .toEqual([...FREJA_CODES].map(([code, { name, stage }]) => [code, name, stage]));
  });

  it('takes 5 to 40 letters and digits with a digit', () => {
    expect(normalizeFrejaNumber(' 3735 0000 0000 0000 17 ')).toBe(NUMBER);
    expect(normalizeFrejaNumber('fr12345')).toBe('FR12345');
    for (const other of ['1234', 'FREJAROAD', 'FR-12345', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeFrejaNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['FREJA', 'FREJA Transport & Logistics A/S', 'FREJA Transport & Logistics']) expect(carrierIdFromName(name), name).toBe('freja');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('freja');
  });
});

describe('FREJA tracker', () => {
  const tracker = (...replies: (() => Response)[]) => {
    const asked: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const lookup = asked.length === 0 ? 'transportId' : 'sscc';
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('referer')])
        .toEqual([FREJA_LOOKUPS[lookup].url, 'POST', frejaRequest(lookup, NUMBER), FREJA_PAGE]);
      asked.push(lookup);
      return replies[asked.length - 1]!();
    });
    return { fetcher, asked, tracker: new FrejaTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the transport ID lookup, then the SSCC lookup, as the page does', async () => {
    expect(frejaRequest('transportId', NUMBER)).toBe(`t=${NUMBER}&dataType=xml`);
    expect(frejaRequest('sscc', NUMBER)).toBe(`s=${NUMBER}&dataType=xml`);
    const first = tracker(json(found));
    await expect(first.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(first.asked).toEqual(['transportId']);
    const second = tracker(json(missingId), json(found));
    await expect(second.tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(second.asked).toEqual(['transportId', 'sscc']);
  });

  it('answers not found only when both lookups say so', async () => {
    await expect(tracker(json(missingId), json(missingSscc)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const refused = JSON.stringify({ success: false, response: {}, errors: [{ text: 'Err002: Service unavailable' }] });
    await expect(tracker(json(refused), json(missingSscc)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json(missingId), json(refused)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json(refused), json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    const { fetcher } = tracker(json(missingId), json(missingSscc));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('asks the SSCC lookup only for a whole SSCC', async () => {
    const asked: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      asked.push(String(url));
      return json(missingId)();
    });
    await expect(new FrejaTracker({ fetcher, recorder: NOOP_RECORDER }).fetch('FR123456789')).rejects.toMatchObject({ kind: 'not_found' });
    expect(asked).toEqual([FREJA_LOOKUPS.transportId.url]);
    expect([isFrejaSscc(NUMBER), isFrejaSscc('373500000000000018'), isFrejaSscc('123456789')]).toEqual([true, false, false]);
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json(missingId), json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
