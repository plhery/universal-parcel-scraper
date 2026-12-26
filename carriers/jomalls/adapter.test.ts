import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, JOMALLS } from './adapter.js';
import { parseItsReply } from './its.js';

// Made-up numbers beyond the ranges in use, and the system's answer for a number without a track.
const NUMBER = 'JMWL9999999981YQ';
const NO_TRACK = '{"code":500,"msg":"此单尚未生成轨迹","data":null}';
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const row = (time: string, content: string, more: Record<string, unknown> = {}) => ({ eventCity: null, flightNo: null, eventCountry: null,
  eventZipCode: null, eventProvince: null, timeZone: '+08:00', location: null, time, content, status: 'H01', ...more });
const sorting = { eventCity: 'guangzhou', eventCountry: 'CN', eventZipCode: '511400', eventProvince: 'guangdong', location: 'guangzhou' };
const waybill = (events: unknown[], more: Record<string, unknown> = {}) => ({ number: NUMBER, oriNumber: null, destCountry: 'FR', oriCountry: 'CN',
  oriChannel: 'LC000', lastStatus: 'H01', localNumber: null, events, ...more });
const answer = (data: unknown, code = 0) => JSON.stringify({ code, msg: 'success', data });
const parse = (events: unknown[], more: Record<string, unknown> = {}) => parseItsReply(answer([waybill(events, more)]), NUMBER, JOMALLS);
const notice = (name: string, number: string, site: string) => `Delivery notice(Last mile courier=${name}. Tracking No.: ${number} Tel:  3631 Tracking website: ${site})`;

describe('Jomalls on goto56’s ITS', () => {
  it('asks its guest page’s lookup for the whole number under the firm’s company id, with no session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(answer([waybill([row('2026-03-02 09:00:00', '已预报')])])));
    await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://express.jomalls.com/its-api/guest/queryTrack?nos=${NUMBER}&companyId=1509095506715103233`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', headers: { Referer: 'https://express.jomalls.com/guest-track' } });
  });

  it('dates each row by the offset it states, places the sorting centre by its city and leaves the flight’s estimates out', () => {
    const result = parse([
      row('2026-03-08 09:23:00', 'Arrived at airport', { location: 'Amsterdam, NL' }),
      row('2026-03-06 23:48:00', 'Estimated Time of International Flight Arrival(Estimated Time of International Flight Arrival 8 Mar, 2026)', { location: 'Amsterdam, NL' }),
      row('2026-03-05 12:12:42', 'In transit to the international airport to abroad', { location: 'SHENZHEN, CN' }),
      row('2026-03-04 18:07:08', '包裹离开分拣中心', { ...sorting, status: 'A06' }),
      row('2026-03-04 11:41:50', '分拣中心已入库', { ...sorting, status: 'A05' }),
      row('2026-03-02 14:31:33', '已预报', { eventCountry: 'CN', status: 'A01' }),
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrived at airport',
      last_update: '2026-03-08T09:23:00+08:00', destination_country: 'FR' });
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-03-08T09:23:00+08:00', 'Amsterdam, NL', 'Arrived at airport', 'in_transit'],
      ['2026-03-05T12:12:42+08:00', 'SHENZHEN, CN', 'In transit to the international airport to abroad', 'in_transit'],
      ['2026-03-04T18:07:08+08:00', 'guangzhou, CN', '包裹离开分拣中心', 'in_transit'],
      ['2026-03-04T11:41:50+08:00', 'guangzhou, CN', '分拣中心已入库', 'accepted'],
      ['2026-03-02T14:31:33+08:00', undefined, '已预报', 'registered'],
    ]);
    expect(result).not.toHaveProperty('delivery_tracking_number');
  });

  it('turns a history listed oldest first around, reads a repeated row once and keeps the wall clock of a row without an offset', () => {
    const first = row('2026-03-02 14:31:33', '已预报', { timeZone: null });
    const result = parse([first, first, row('2026-03-04 11:41:50', '分拣中心已入库', sorting)]);
    expect(result.events).toHaveLength(2);
    expect(result).toMatchObject({ current_stage: 'accepted', last_update: '2026-03-04T11:41:50+08:00' });
    expect(result.events![1]).toEqual({ local_time: '2026-03-02T14:31:33', description: '已预报', stage: 'registered', stage_source: 'carrier_map' });
  });

  it('names the courier SFC’s delivery notice points to, and gives the number alone when nothing settles the courier', () => {
    const scan = row('2026-03-05 06:03:34', 'Departured from SFC warehouse');
    const colissimo = '6A00000000199';
    expect(parse([scan, row('2026-03-05 06:03:33', notice('Colissimo', colissimo, 'https://www.laposte.fr/outils/suivre-vos-envois'))], { oriNumber: colissimo }))
      .toMatchObject({ delivery_carrier: 'la-poste', delivery_tracking_number: colissimo });
    // A China Post item sent on without SFC: the number is one carrier's alone.
    expect(parse([scan], { oriNumber: 'LV000000005CN' })).toMatchObject({ delivery_carrier: 'china-post', delivery_tracking_number: 'LV000000005CN' });
    const unsettled = parse([scan], { oriNumber: '123456789012' });
    expect(unsettled.delivery_tracking_number).toBe('123456789012');
    expect(unsettled).not.toHaveProperty('delivery_carrier');
    expect(parse([scan], { oriNumber: NUMBER })).not.toHaveProperty('delivery_tracking_number');
  });

  it('keeps a number without a track, a failed lookup, an empty history and a changed reply apart', async () => {
    const read = (body: string) => () => parseItsReply(body, NUMBER, JOMALLS);
    expect(read(NO_TRACK)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(read('{"code":500,"msg":"系统错误：null","data":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([{ ...waybill([]), number: 'JMWL9999999982YQ' }]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([waybill([], { oriNumber: 'LV000000005CN' })]))).toThrow(expect.objectContaining({ name: 'NoHistoryError',
      deliveryCarrier: 'china-post', deliveryTrackingNumber: 'LV000000005CN' }));
    for (const body of ['[]', answer(null), answer([waybill([row('2026-02-30 10:00:00', '已预报')])]), answer([waybill([null])]), '<html></html>']) {
      expect(read(body), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(read('<title>Just a moment...</title>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const track = (response: () => Response) => adapter(environment(async () => response())).track({ number: NUMBER });
    await expect(track(() => reply('', 302))).rejects.toMatchObject({ kind: 'transport', status: 302 });
    await expect(track(() => reply('<title>Just a moment...</title>', 403))).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks once more when the first request fails to reach the tracker, and nothing for another shape', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => reply(NO_TRACK));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(adapter(environment(fetcher)).track({ number: 'JMWX9999999981YQ' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('is asked for its numbers, and its map reads providers’ copies of its rows and SFC’s', async () => {
    const answered = await createTracker({ providers: [], fetcher: async () => reply(answer([waybill([row('2026-03-04 11:41:50', '分拣中心已入库', sorting)])])) })
      .track({ number: NUMBER });
    expect(answered).toMatchObject({ carrier: 'jomalls', source: 'jomalls' });
    const stageOf = (description: string) => statusMapAnswer({ carrier: 'jomalls', providerCode: null, description });
    expect(stageOf('Order created successfully，Parcel Data Received')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(stageOf('Arrived at jomalls export center，the weighing district of warehouse')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(stageOf('SFC driver pick-up')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(stageOf('Delivery notice')).toMatchObject({ kind: 'intentional_gap' });
    expect(stageOf('退件')).toEqual({ kind: 'unknown' });
  });
});
