import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { BOOKING, EQUIPMENT, parseTrailerBridgeReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withFields = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Trailer Bridge', () => {
  it('reads the status in capitals as the page shows it, staged by the shared wording rules, and the estimated arrival day', () => {
    const result = parseTrailerBridgeReply(found, ' 4000001 ', BOOKING);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'IN TRANSIT', last_update: null, expected_delivery: '2026-12-18', summary_only: true, events: [] });
    expect(JSON.stringify(result)).not.toMatch(/TESTVIN|TB2651|Jacksonville|San Juan/);
    expect(parseTrailerBridgeReply(found, 'tbzu 1234567', EQUIPMENT)).toMatchObject({ last_status_text: 'IN TRANSIT' });
    expect(parseTrailerBridgeReply(withFields({ estimateArrivalDate: '2026-12-18T00:00:00' }), '4000001', BOOKING))
      .toMatchObject({ expected_delivery: '2026-12-18' });
  });

  it('drops the estimate once the shipment has arrived or been delivered, and names an estimate it cannot read', () => {
    expect(parseTrailerBridgeReply(withFields({ status1: 'Arrived' }), '4000001', BOOKING)).toMatchObject({ expected_delivery: null });
    expect(parseTrailerBridgeReply(withFields({ status1: 'Delivered' }), '4000001', BOOKING))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    const unread = parseTrailerBridgeReply(withFields({ status1: 'Booked', estimateArrivalDate: 'Dec 18' }), '4000001', BOOKING);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'BOOKED', expected_delivery: null, unread_estimates: ['estimateArrivalDate'] });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads the unknown message as not found, a shipment without a status as no history, and an error or another shipment as inconclusive', () => {
    expect(() => parseTrailerBridgeReply(missing, 'ZZZU9999999', EQUIPMENT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTrailerBridgeReply(withFields({ status1: '' }), '4000001', BOOKING)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const failed = withFields({ status1: '', errorMessage: 'Data access failed. Please contact the system administrator.' });
    expect(() => parseTrailerBridgeReply(failed, '4000001', BOOKING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrailerBridgeReply(found, '4000002', BOOKING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTrailerBridgeReply(found, 'TBZU1234568', EQUIPMENT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and takes a page in place of the lookup for an unavailable tracker', () => {
    for (const body of ['', '[]', '{"status1":"In Transit"}', withFields({ errorMessage: null }), withFields({ status1: 3 })]) {
      expect(() => parseTrailerBridgeReply(body, '4000001', BOOKING), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseTrailerBridgeReply('<html><title>Error</title></html>', '4000001', BOOKING)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('asks a booking number, then the same digits as equipment, and anything else as equipment, in the address with an empty body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' 4000001 ' })).rejects.toMatchObject({ kind: 'not_found' });
    const asked = fetcher.mock.calls.map(([url]) => Object.fromEntries(new URL(String(url)).searchParams));
    expect(asked).toEqual([{ inputKind: '1', value: '4000001' }, { inputKind: '2', value: '4000001' }]);
    expect(String(fetcher.mock.calls[0]![0])).toMatch(new RegExp(`^${LOOKUP}\\?`));
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '' });
    fetcher.mockClear();
    await expect(tracker.recognize!('tbzu 9999999')).resolves.toEqual({ known: false });
    await expect(tracker.track({ number: '99999999999' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('inputKind'))).toEqual(['2', '2']);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('4000001')).resolves.toMatchObject({ known: true });
    expect(answered).toHaveBeenCalledTimes(1);
    for (const number of ['TB1', 'ABCDEFGH', 'TBZU;1234567', '-1234']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '4000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '4000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
