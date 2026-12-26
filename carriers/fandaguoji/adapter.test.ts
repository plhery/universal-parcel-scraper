import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, FANDAGUOJI_API, FandaguojiTracker, fandaguojiLookupUrl } from './adapter.js';
import { fandaguojiText, normalizeFandaguojiNumber, parseFandaguoji } from './parser.js';
import { fandaguojiStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const INDONESIA = numbers.records[1]!.number;
const TAIWAN = numbers.records[2]!.number;
const UNKNOWN = '9999999999';
type Fixture = 'delivered' | 'indonesia' | 'taiwan' | 'not-found';
const raw = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const changed = (from: string | RegExp, to: string) => raw('delivered').replace(from, to);
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
// The placeholders the fixtures carry for the couriers, their phones, a store's address and who received a parcel.
const PEOPLE = /张三|李四|13800000000|13900000000|某某路|NAMA|RECEIVED BY|电话|电联/u;

describe('Fardar International tracking lookup', () => {
  it('asks the tracker for the whole waybill through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 4)} ${NUMBER.slice(4, 7)}-${NUMBER.slice(7)}`;
    const result = await new FandaguojiTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(fandaguojiLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(FANDAGUOJI_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ TrackNum: NUMBER });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fandaguoji', step: 'direct', outcome: 'ok' }));
  });

  it('reads a parcel SF Express delivered, newest first, with wall clocks and SF as the delivery carrier', () => {
    const result = parseFandaguoji(raw('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '[济南市]您的快件已派送至本人', last_update: null, last_update_local: '2026-11-16T08:22:51',
      expected_delivery: null, delivery_carrier: 'sf-express', delivery_tracking_number: 'SF0206671203588',
      signed_by: '本人', courier_name: '张三', courier_phone: '13800000000', destination_country: 'CN' });
    const events = result.events!;
    expect(events.every((event) => !event.time && event.local_time && event.stage_source === 'carrier_map')).toBe(true);
    const clocks = events.map((event) => event.local_time as string);
    expect(clocks).toEqual([...clocks].sort().reverse());
    expect(events[0]).toEqual({ local_time: '2026-11-16T08:22:51', location: '济南市', description: '[济南市]您的快件已派送至本人',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toMatchObject({ description: '[济南市]快件交给快递员，正在派送途中', stage: 'out_for_delivery' });
    expect(events[2]).toMatchObject({ description: '[济南市]快件到达 【济南平阴文化街店】', stage: 'in_transit' });
    expect(events.find((event) => event.description === '转单：SF0206671203588'))
      .toMatchObject({ local_time: '2026-11-14T11:23:26', location: 'SHEN ZHEN CENTER', stage: 'in_transit' });
    expect(events.find((event) => event.local_time === '2026-11-14T11:30:07')).toMatchObject({ description: '[深圳市]顺丰速运 已收取快件' });
    expect(events.at(-1)).toEqual({ local_time: '2026-11-07T14:35:07', location: '越南SGN', description: 'PICKED UP', stage: 'accepted',
      stage_source: 'carrier_map' });
    // The rows' words leave out the couriers, their phones and the store's address; the closing notices stay out.
    expect(viewerText(result)).not.toMatch(PEOPLE);
    expect(JSON.stringify(result)).not.toMatch(/李四|13900000000/u);
    expect(JSON.stringify(result)).not.toMatch(/地址|您的体验|不负所托|请您放心/u);
  });

  it('reads the partner\'s rows abroad, with who received the parcel in its own field', () => {
    const result = parseFandaguoji(raw('indonesia'), INDONESIA);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'DELIVERED', last_update_local: '2026-11-13T16:25:00',
      signed_by: 'NAMA', destination_country: 'ID' });
    const signer = (words: string) => parseFandaguoji(raw('indonesia').replaceAll('RECEIVED BY NAMA', `RECEIVED BY ${words}`), INDONESIA).signed_by;
    expect(signer('NAMA / 0812 0000 0000')).toBe('NAMA');
    expect(signer('CUSTOMER')).toBeUndefined();
    expect(result).not.toHaveProperty('delivery_carrier');
    const descriptions = result.events!.map((event) => event.description);
    expect(descriptions).toContain('SPPB:FINISHED CUSTOM CLEARANCE');
    expect(descriptions).toContain('NOTICE OF ARRIVAL');
    // The tracker's pick-up in two cases at one clock reads once.
    expect(result.events!.filter((event) => event.local_time === '2026-11-04T19:27:18')).toHaveLength(1);
    expect(viewerText(result)).not.toMatch(PEOPLE);
  });

  it('reads a forwarding number no carrier\'s rules claim as a row, with no delivery carrier', () => {
    const result = parseFandaguoji(raw('taiwan'), TAIWAN);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: '【收发章签收】已签收', destination_country: 'TW' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result.events!.find((event) => event.description?.startsWith('转单'))).toMatchObject({ stage: 'in_transit' });
  });

  it('keeps a row\'s first words without the names, phones, signer or address it gives', () => {
    expect(fandaguojiText('DELIVERED:RECEIVED BY NAMA')).toBe('DELIVERED');
    expect(fandaguojiText('快件已在[河内]签收，签收人[某某]')).toBe('快件已在[河内]签收');
    expect(fandaguojiText('[济南市]快件交给【张三，联系电话：13800000000】，正在派送途中（如有任何问题可先联系我）'))
      .toBe('[济南市]快件交给快递员，正在派送途中');
    expect(fandaguojiText('[济南市]您的快件已派送至本人，如有疑问请电联快递员【张三，电话：13800000000】。您的体验对于我们至关重要'))
      .toBe('[济南市]您的快件已派送至本人');
    expect(fandaguojiText('[深圳市]顺丰速运 已收取快件，您的期待，我们定竭诚守护，不负所托。如有疑问请电联快递员【李四，电话：+8613900000000】'))
      .toBe('[深圳市]顺丰速运 已收取快件');
    expect(fandaguojiText('[济南市]快件到达 【济南某店，地址：某某路1号】')).toBe('[济南市]快件到达 【济南某店】');
    expect(fandaguojiText('派送中，快递员张三 13800000000')).toBe('派送中');
    expect(fandaguojiText('车辆正在长途运输中，车辆临近【韶关市】，请您放心')).toBe('车辆正在长途运输中，车辆临近【韶关市】');
    expect(fandaguojiText('【深圳运务】已装袋，袋号【761261104020】清关条码【761261104020】'))
      .toBe('【深圳运务】已装袋，袋号【761261104020】清关条码【761261104020】');
    expect(fandaguojiText('ARRIVAL:JAKARTA || BC 1.1 : 101084')).toBe('ARRIVAL:JAKARTA || BC 1.1 : 101084');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseFandaguoji(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // Another number's page.
    expect(() => parseFandaguoji(raw('delivered'), '7632306092')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFandaguoji(raw('not-found'), '9999999998')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFandaguoji(changed('2026/11/7 14:35:07', '2026/13/7 14:35:07'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFandaguoji(changed(/Track Result/u, 'Track Rows'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A waybill the tracker knows without rows yet.
    const rowless = raw('delivered').replace(/(Track Result[\s\S]*?<\/tr>[\s\S]*?<\/tr>)[\s\S]*?(<\/table>)/u,
      '$1<tr><td colspan="15">No Track Result！</td></tr>$2');
    expect(() => parseFandaguoji(rowless, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const lookup = (body: string, init?: ResponseInit) => new FandaguojiTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(raw('not-found').replaceAll(UNKNOWN, NUMBER))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://43.247.68.241:8028/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><body>Server Error in \'/\' Application.</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a waybill shape only, without a request', async () => {
    expect(normalizeFandaguojiNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const number of ['1234567', 'FD7632306091', '1'.repeat(15), '7632/306091', '']) {
      expect(() => normalizeFandaguojiNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FandaguojiTracker({ fetcher }).fetch('12')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new FandaguojiTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'fandaguoji', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the rows by their wording, whatever station or place they name', () => {
    expect(fandaguojiStage('ARRIVED AT FDE TAI ZHONG STATION')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(fandaguojiStage('Picked up')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(fandaguojiStage('转单：LSZ000347823')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(fandaguojiStage('快件已在[台北]签收')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMap.stage(null, 'COMPANY STAMP')).toBe('delivered');
    expect(statusMap.stage('1', 'COMPANY STAMP')).toBeUndefined();
    const forecast = 'ESTIMATED TIME OF ARRIVAL:ETA IN CGK 06 NOV 13:20';
    expect(fandaguojiStage(forecast)).toBeNull();
    expect(statusMapAnswer({ carrier: 'fandaguoji', description: forecast })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });
});
