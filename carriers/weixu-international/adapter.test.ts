import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseT6, T6Tracker } from '../eudore/t6.js';
import { adapter, WEIXU } from './adapter.js';

// The example waybill on Weixu's tracking page, whose tracker's answer the fixtures keep, and a made-up number.
const NUMBER = '1ST08280080856';
const UNKNOWN = '1ST00000000025';
const READ_AT = Date.parse('2026-12-03T12:00:00Z');
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const response = (body: string, type = 'application/json') => new Response(body, { status: 200, headers: { 'content-type': type } });

describe('Weixu International Logistics on the T6 platform', () => {
  it('takes the line’s names', () => {
    for (const name of ['Weixu International Logistics', '威旭国际物流', '威旭国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('weixu-international');
  });

  it('searches the number on its own tracker over plain HTTP, then asks for the timeline of the waybill found', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(text('list.json')))
      .mockResolvedValueOnce(response(text('item.html'), 'text/html;charset=utf-8'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await adapter({ fetcher, recorder } as never).track({ number: NUMBER.toLowerCase() }, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    const [[listUrl, listInit], [itemUrl, itemInit]] = fetcher.mock.calls as [[URL, RequestInit], [URL, RequestInit]];
    expect(String(listUrl)).toBe('http://120.55.41.78:8180/trackList');
    expect(Object.fromEntries(listInit.body as URLSearchParams)).toMatchObject({ 'searchList.waybillnumber': NUMBER, searchLang: 'zh' });
    expect(String(itemUrl)).toBe('http://120.55.41.78:8180/trackItem');
    expect(Object.fromEntries(itemInit.body as URLSearchParams)).toEqual({ orderpkid: '173674', waybillnumber: NUMBER, searchLang: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'weixu-international', step: 'direct', outcome: 'ok' }));
  });

  it("reads the timeline on its places' clocks, staged by the shared wording rules, with the delivery's postcode and without the references", () => {
    const result = parseT6(JSON.parse(text('list.json')), text('item.html'), NUMBER, WEIXU, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'Delivered Left at garage. Signature Service not requested.', last_update: '2026-03-13T11:29:30-04:00',
      destination_country: 'US', receiver_address: '30315', delivery_tracking_number: '399513119318' });
    const events = result.events ?? [];
    expect(events).toHaveLength(21);
    expect(events[0]).toEqual({ local_time: '2026-03-13T11:29:30', time: '2026-03-13T11:29:30-04:00', time_zone: 'America/New_York',
      time_zone_basis: 'place', location: 'United States Atlanta', description: 'Delivered Left at garage. Signature Service not requested.',
      stage: 'delivered', stage_source: 'wording:language' });
    expect(events.at(-1)).toEqual({ local_time: '2026-03-09T19:31:00', time: '2026-03-09T19:31:00+08:00', time_zone: 'Asia/Shanghai',
      time_zone_basis: 'place', location: 'China XUCHANG', description: 'Shipment Pickup', stage: 'accepted', stage_source: 'wording:language' });
    // A row naming only the country keeps its wall clock alone.
    expect(events.find((event) => event.location === 'United States')).toEqual({ local_time: '2026-03-11T22:32:34', location: 'United States',
      description: 'United States, in transit via fedex tracking number 399513119318', stage: 'in_transit', stage_source: 'wording:language' });
    expect(JSON.stringify(result)).not.toMatch(/13751192|SYS260309/);
  });

  it('reads the search for an unknown number as not found, and recognizes neither it nor a malformed number', async () => {
    expect(() => parseT6(JSON.parse(text('not-found.json')), text('item.html'), UNKNOWN, WEIXU, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(response(text('not-found.json')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    const fetcher = vi.fn<typeof fetch>();
    await expect(new T6Tracker(WEIXU, { fetcher }).fetch('1ST/24')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never).recognize!('1ST/24', {})).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
