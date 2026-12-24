import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ANON_KEY, LOOKUP } from './adapter.js';
import { parseTuffnellsReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tuffnells', () => {
  it('reads the scans newest first at their instants, once each, staged by their status, and the parcel by its own', () => {
    const result = parseTuffnellsReply(found, ' tn0000000017 ');
    expect(result.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-10-13T07:41:00.512Z', 'Bristol', 'Out for delivery, Tue 13 Oct, 8am to 6pm', 'out_for_delivery', 'out_for_delivery'],
      ['2026-10-12T11:30:00.000Z', 'Bristol', 'Delivery attempted. No answer at the door', 'failed_attempt', 'failed_attempt'],
      ['2026-10-09T21:10:00.000Z', 'Leeds', 'Left Leeds', 'in_transit', 'in_transit'],
      ['2026-10-09T17:02:00.000Z', 'Leeds hub', 'In transit', 'at_depot', 'in_transit'],
      ['2026-10-09T13:22:00.000Z', 'Leeds', 'Collected from the sender', 'collected', 'accepted'],
      ['2026-10-08T14:02:11.482Z', undefined, 'Booked on account. Collection Fri 9 Oct, 9am to 5pm.', 'booked', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Out for delivery, Tue 13 Oct, 8am to 6pm', last_update: '2026-10-13T07:41:00.512Z', expected_delivery: '2026-10-13 08:00–18:00',
      service_name: 'Next day', receiver_address: 'Bristol BS1', courier_name: 'Example' });
    // The photos, the coordinates and the journey stay out.
    expect(JSON.stringify(result)).not.toMatch(/photo|51\.45|"lat"|"lng"|journey/);
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('records every status the page names with a stage, and reads an unlisted one by the scan and its wording', () => {
    for (const { code, stage } of statuses.entries) expect(statusMap.stage(code, 'any'), code).toBe(stage);
    const unlisted = parseTuffnellsReply(withReply({ status: 'on_hold', events: [{ created_at: '2026-10-12T11:30:00Z', status: 'on_hold', description: 'Delivered to the neighbour' }] }), 'TN0000000017');
    expect(unlisted).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    expect(unlisted.events![0]).toMatchObject({ provider_code: 'on_hold', stage: 'delivered' });
    const delivered = parseTuffnellsReply(withReply({ status: 'delivered', window: { date: '2026-10-13' } }), 'TN0000000017');
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    const ranged = parseTuffnellsReply(withReply({ window: null, deliveryWindow: { from: '2026-10-12', to: '2026-10-14', label: 'x' } }), 'TN0000000017');
    expect(ranged).toMatchObject({ expected_delivery: '2026-10-14', expected_delivery_from: '2026-10-12' });
    expect(parseTuffnellsReply(withReply({ window: { date: '2026-02-30' } }), 'TN0000000017')).toMatchObject({ expected_delivery: null });
  });

  it('reads the driver of a round, who signed, and why a parcel was left without a signature', () => {
    const read = (fields: Record<string, unknown>) => parseTuffnellsReply(withReply(fields), 'TN0000000017');
    const out = read({ driver: { firstName: 'Inventeddriver' }, to: 'Inventedtown', deliveryPostcodeDistrict: null });
    expect(out).toMatchObject({ courier_name: 'Inventeddriver', receiver_address: 'Inventedtown' });
    expect(viewerText(out)).not.toContain('Inventeddriver');
    const signed = read({ status: 'delivered', epod: { at: '2026-10-13T09:02:00Z', signedBy: 'Invented Signer', leftSafe: false } });
    expect(signed).toMatchObject({ signed_by: 'Invented Signer' });
    expect(signed).not.toHaveProperty('courier_name');
    expect(viewerText(signed)).not.toContain('Invented Signer');
    const left = read({ status: 'delivered', epod: { leftSafe: true, signedBy: null, reason: 'no_answer' } });
    expect(left).toMatchObject({ delivery_note: 'Left safe: No answer at the door' });
    expect(viewerText(left)).not.toContain('Left safe');
    const bare = read({ driver: null, to: 'Bristol', deliveryPostcodeDistrict: null, service: null, epod: { signedBy: 'Invented Signer' } });
    for (const field of ['courier_name', 'receiver_address', 'service_name', 'signed_by', 'delivery_note']) expect(bare, field).not.toHaveProperty(field);
  });

  it('names the delivery partner its tracking link names, by the catalog’s link rules', () => {
    const partner = { trackingUrl: 'https://my.dxdelivery.com/query?tracking_number=C1234567' };
    expect(parseTuffnellsReply(withReply({ deliveryPartner: partner }), 'TN0000000017')).toMatchObject({ delivery_carrier: 'dx', delivery_tracking_number: 'C1234567' });
    expect(parseTuffnellsReply(withReply({ deliveryPartner: partner, status: 'cancelled' }), 'TN0000000017')).not.toHaveProperty('delivery_carrier');
    expect(parseTuffnellsReply(withReply({ deliveryPartner: { trackingUrl: 'https://example.com/track/1234' } }), 'TN0000000017')).not.toHaveProperty('delivery_carrier');
    expect(() => parseTuffnellsReply(withReply({ status: 'booked', events: [], deliveryPartner: partner }), 'TN0000000017'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'dx', deliveryTrackingNumber: 'C1234567' }));
  });

  it('binds the reply to the number, or to the consignment a booking reference opens', () => {
    expect(() => parseTuffnellsReply(found, 'TN0000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseTuffnellsReply(found, 'SO-10492')).toMatchObject({ canonical_tracking_number: 'TN0000000017', current_stage: 'out_for_delivery' });
    expect(() => parseTuffnellsReply(withReply({ trackingNumber: 'OTHER-1' }), 'SO-10492')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the 404 naming the number as not found, and keeps refusals, browser checks and a refused key apart from it', () => {
    expect(() => parseTuffnellsReply(missing, 'TN0000000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTuffnellsReply(missing, 'TN000000000', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTuffnellsReply(missing, 'TN0000000002', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const gone = JSON.stringify({ code: 'NOT_FOUND', message: 'Requested function was not found' });
    expect(() => parseTuffnellsReply(gone, 'TN0000000001', 404)).toThrow(expect.objectContaining({ kind: 'transport', status: 404 }));
    const rotated = JSON.stringify({ code: 'UNAUTHORIZED_LEGACY_JWT', message: 'Invalid JWT' });
    expect(() => parseTuffnellsReply(rotated, 'TN0000000001', 401)).toThrow(expect.objectContaining({ kind: 'transport', status: 401 }));
    const empty = JSON.stringify({ error: 'Enter the tracking number (like TN0123456789) or booking reference from your confirmation.' });
    expect(() => parseTuffnellsReply(empty, 'TN0000000001', 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTuffnellsReply(JSON.stringify({ error: 'Complete the Turnstile check' }), 'TN0000000001', 403)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseTuffnellsReply('<html><title>Just a moment...</title></html>', 'TN0000000001', 403)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseTuffnellsReply('<html><title>Just a moment...</title></html>', 'TN0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseTuffnellsReply('<html>Service Unavailable</html>', 'TN0000000001', 503)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseTuffnellsReply(withReply({ events: [] }), 'TN0000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', '{}', withReply({ status: 1 }), withReply({ events: {} }), withReply({ events: ['x'] }),
      withReply({ events: [{ created_at: '2026-10-12 11:30:00', status: 'in_transit' }] }),
      withReply({ events: [{ created_at: '2026-02-30T11:30:00Z', status: 'in_transit' }] })]) {
      expect(() => parseTuffnellsReply(body, 'TN0000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number with the page’s anon key, as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'tn 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TN0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', headers: expect.objectContaining({ apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` }) });
    expect(JSON.parse(String(init!.body))).toEqual({ trackingNumber: 'TN0000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TN0000000017')).resolves.toMatchObject({ known: true });
    for (const number of ['TN00;0001', 'ABCDEFGH', 'TN1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TN0000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'TN0000000017' })).rejects.toMatchObject({ kind: 'transport' });
    const rotated = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"code":"UNAUTHORIZED_LEGACY_JWT","message":"Invalid JWT"}', { status: 401 }));
    await expect(adapter(environment(rotated)).track({ number: 'TN0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
