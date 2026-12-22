import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseT6, T6Tracker } from '../eudore/t6.js';
import { adapter, MEIYI } from './adapter.js';
import { meiyiStage } from './status.js';

// Made-up numbers: the synthetic waybill's, and one the tracker answers as unknown in `not-found.json`.
const NUMBER = 'MEIYI9900000017';
const UNKNOWN = 'MEIYI9900000025';
const READ_AT = Date.parse('2026-11-27T12:00:00Z');
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const response = (body: string, type = 'application/json') => new Response(body, { status: 200, headers: { 'content-type': type } });

describe('Meiyi on the T6 platform', () => {
  it('searches the number on its own tracker over plain HTTP, then asks for the timeline of the waybill found', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(text('list.json')))
      .mockResolvedValueOnce(response(text('item.html'), 'text/html;charset=utf-8'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await adapter({ fetcher, recorder } as never).track({ number: NUMBER }, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    const [[listUrl, listInit], [itemUrl, itemInit]] = fetcher.mock.calls as [[URL, RequestInit], [URL, RequestInit]];
    expect(String(listUrl)).toBe('http://8.129.30.247:9999/trackList');
    expect(Object.fromEntries(listInit.body as URLSearchParams)).toMatchObject({ 'searchList.waybillnumber': NUMBER, searchLang: 'zh' });
    expect(String(itemUrl)).toBe('http://8.129.30.247:9999/trackItem');
    expect(Object.fromEntries(itemInit.body as URLSearchParams)).toEqual({ orderpkid: '7001', waybillnumber: NUMBER, searchLang: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'meiyi', step: 'direct', outcome: 'ok' }));
  });

  it("reads the timeline on its places' clocks, staged by the shared wording rules, with the delivery's postcode", () => {
    const result = parseT6(JSON.parse(text('list.json')), text('item.html'), NUMBER, MEIYI, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收',
      last_update: '2026-11-20T10:15:00-08:00', destination_country: 'US', receiver_address: '90001' });
    expect(result.events).toEqual([
      { local_time: '2026-11-20T10:15:00', time: '2026-11-20T10:15:00-08:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'place',
        location: 'LOS ANGELES, CA, 90001, US', description: '已签收', stage: 'delivered', stage_source: 'wording:language' },
      { local_time: '2026-11-12T14:30:00', time: '2026-11-12T14:30:00-08:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'place',
        location: 'LOS ANGELES, CA, US', description: '清关完成', stage: 'in_transit', stage_source: 'wording:language' },
      { local_time: '2026-10-28T18:00:00', time: '2026-10-28T18:00:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place',
        location: 'SHENZHEN, CHINA', description: '货物已离港' },
      { local_time: '2026-10-26T09:20:00', time: '2026-10-26T09:20:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
        description: '货物已入仓' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/MYREF|MY261026/);
    expect(meiyiStage('货物已离港')).toBeNull();
  });

  it('reads the search for an unknown number as not found, and recognizes neither it nor a malformed number', async () => {
    expect(() => parseT6(JSON.parse(text('not-found.json')), text('item.html'), UNKNOWN, MEIYI, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(response(text('not-found.json')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    const fetcher = vi.fn<typeof fetch>();
    await expect(new T6Tracker(MEIYI, { fetcher }).fetch('MY/24')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never).recognize!('MY/24', {})).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
