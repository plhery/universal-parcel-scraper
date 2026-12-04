import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseZipasgoReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const pkg = reply.member[0];
const withPackage = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, member: [{ ...pkg, ...fields }, reply.member[1]] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ZipasGo', () => {
  it('reads the package\'s events newest first at the clocks the page shows, once each, staged by the shared wording rules', () => {
    const result = parseZipasgoReply(found, ' zz0000000101 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-13T11:26:58', 'Kaunas', 'Delivered', 'delivered'],
      ['2026-03-13T08:01:37', 'Kaunas', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-12T16:40:00', 'Vilnius', 'Handed over to the partner carrier', 'in_transit'],
      ['2026-03-11T15:40:51', 'Vilnius', 'Parcel received at the sorting centre', 'in_transit'],
      ['2026-03-10T09:14:22', undefined, 'Shipment information received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-13T11:26:58', expected_delivery: null,
      delivery_tracking_number: '0000000000101' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('tracking.example');
  });

  it('shows a date with another offset at its UTC clock, as the page does, and finds the package by its partner\'s number', () => {
    const shifted = parseZipasgoReply(withPackage({ events: [{ description: 'In transit', date: '2026-03-14T10:32:05+02:00', location: 'Riga' }] }),
      'ZZ0000000101');
    expect(shifted).toMatchObject({ last_update_local: '2026-03-14T08:32:05', last_update: null });
    const unzoned = parseZipasgoReply(withPackage({ events: [{ description: 'In transit', date: '2026-03-14 10:32', location: null }] }), 'ZZ0000000101');
    expect(unzoned.last_update_local).toBe('2026-03-14T10:32:00');
    const partner = JSON.stringify({ ...reply, view: { '@id': '/api/customer/tracking?trackingId=0000000000101' } });
    expect(parseZipasgoReply(partner, '0000000000101')).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads an empty collection as not found, a package without events as no history, and another number as inconclusive', () => {
    expect(() => parseZipasgoReply(missing, 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseZipasgoReply(missing, 'ZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const listed = JSON.stringify({ ...reply, view: { '@id': '/api/customer/tracking?trackingId=ZZ0000000102' } });
    expect(() => parseZipasgoReply(listed, 'ZZ0000000102')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const partial = JSON.stringify({ ...reply, view: { '@id': '/api/customer/tracking?trackingId=ZZ00000001' } });
    expect(() => parseZipasgoReply(partial, 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const blank = withPackage({ events: [{ description: ' ', date: '2026-03-14T10:32:05+00:00' }] });
    expect(() => parseZipasgoReply(blank, 'ZZ0000000101')).toThrow(expect.objectContaining({ name: 'NoHistoryError', deliveryTrackingNumber: '0000000000101' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ member: {} }), withPackage({ events: {} }), withPackage({ events: ['x'] }),
      JSON.stringify({ ...reply, member: ['x'] }), withPackage({ events: [{ description: 'In transit', date: '14/03/2026 10:32' }] }),
      withPackage({ events: [{ description: 'In transit', date: '2026-02-30T10:32:00+00:00' }] })]) {
      expect(() => parseZipasgoReply(body, 'ZZ0000000101'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://zipasgo.com/api/customer/tracking?trackingId=ZZ0000000001');
    expect(init).toMatchObject({ method: 'GET' });
    expect(new Headers(init!.headers).get('accept')).toBe('application/ld+json');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('ZZ0000000101')).resolves.toMatchObject({ known: true });
    for (const number of ['ZZ0000;0001', 'ABCDEFGH', 'ZZ1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'ZZ0000000101' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"status":404}', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'ZZ0000000101' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
