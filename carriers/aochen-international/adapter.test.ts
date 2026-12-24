import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseAochenReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const sample = JSON.parse(found).data[0];
const withScans = (scans: unknown) => JSON.stringify({ code: 200, message: 'success', data: [{ ...sample, trackingInfoList: scans }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('AC Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['AC Logistics', '澳辰', '澳辰国际物流']) expect(carrierIdFromName(name), name).toBe('aochen-international');
    expect(detectCarrierMatch('ACWL25112502711').candidates).not.toContain('aochen-international');
  });

  it('reads the job’s scans newest first, on their wall clocks, by its job number or a reference', () => {
    const result = parseAochenReply(found, ' acwl25112502711 ');
    expect(result.events).toHaveLength(14);
    expect(result.events?.slice(0, 2).map(({ local_time, location, description }) => [local_time, location, description])).toEqual([
      ['2025-12-04T17:11:00', 'AUSTRALIA', '已交当地快递公司（Shipment despatched to courier）'],
      ['2025-12-04T17:11:00', 'AUSTRALIA', '已交付分拣仓，正在二次分拣(The goods are undergoing secondary sorting at the sorting warehouse.)'],
    ]);
    expect(result.events?.at(-1)).toMatchObject({ local_time: '2025-11-25T19:00:26', description: '提交预报' });
    expect(result).toMatchObject({ last_status_text: '已交当地快递公司（Shipment despatched to courier）',
      last_update: null, last_update_local: '2025-12-04T17:11:00', destination_country: 'AU' });
    // A destination that is no country's name is left out.
    expect(parseAochenReply(JSON.stringify({ code: 200, data: [{ ...sample, englishDestination: 'FBA ONT8' }] }), 'ACWL25112502711')).not.toHaveProperty('destination_country');
    expect(parseAochenReply(found, 'ACKY3P25112606').events).toEqual(result.events);
    const delivered = parseAochenReply(withScans([{ scanDatetime: '2025-12-05 10:00:00', remark: '已签收(Delivered)', location: 'SYDNEY' }]), 'ACWL25112502711');
    expect(delivered).toMatchObject({ status: 'delivered' });
  });

  it('reads no rows or another number’s row as not found, a refusal as inconclusive and scans without words as no history', () => {
    expect(() => parseAochenReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAochenReply(JSON.stringify({ code: 200, data: [] }), 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAochenReply(found, 'ACWL2511250271')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAochenReply(JSON.stringify({ code: 500, message: '系统繁忙', data: null }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAochenReply(withScans([{ scanDatetime: '2025-12-04 17:11:00', remark: '' }]), 'ACWL25112502711'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseAochenReply('<html><title>Just a moment...</title></html>', 'ACWL25112502711')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: {} }), JSON.stringify({ code: 200, data: ['x'] }),
      withScans({}), withScans([{ scanDatetime: '04/12/2025', remark: 'x' }]), withScans(['x'])]) {
      expect(() => parseAochenReply(body, 'ACWL25112502711'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?trackingNumbers=TEST0000000001`);
    await expect(tracker.track({ number: 'ACWL 2511 2502711, ACKY3P25112606' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'ACWL25112502711' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
