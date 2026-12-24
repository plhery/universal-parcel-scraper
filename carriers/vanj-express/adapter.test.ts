import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, VANJ_EXPRESS } from './adapter.js';
import { normalizeYuntisoftNumber, parseYuntisoftReply, yuntisoftLookupUrl, YuntisoftTracker } from './yuntisoft.js';

// A made-up number, and the system's answer for a number the tenant does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
type Waybill = Record<string, unknown>;
const answer = (waybill: Waybill, change: Record<string, unknown> = {}) => JSON.stringify({ IsSuccess: true,
  Data: [{ OrderId: null, OrderNO: null, ReferenceNO: UNKNOWN, TrackingNumber: null, Piece: null, Weight: null, GrossWeight: null,
    VolumeWeight: null, Country: null, LastTime: null, Activity: null, Status: '运单不存在', TrackList: null, Pieces: null, ...waybill }],
  Message: '请求成功', Code: 200, ...change });
const NOT_FOUND = answer({});
// A synthetic found reply in the shape the tracker's page reads: rows newest first, each a wall clock, a text and a place.
const FOUND = answer({ ReferenceNO: UNKNOWN, TrackingNumber: '1234567890', Country: '美国', Status: '运输中', TrackList: [
  { DateTime: '2026-11-20 08:15:00', Activity: 'Shipment picked up', Location: 'YIWU - CHINA' },
  { DateTime: '2026/11/18 9:05', Activity: '快件已揽收', Location: '义乌' },
  { DateTime: '2026-11-17 17:30:12', Activity: '已下单', Location: '' },
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('VANJ Express on YUNTISOFT', () => {
  it('names the courier and the signer a row names', () => {
    const result = parseYuntisoftReply(answer({ Status: '已签收', TrackList: [{ DateTime: '2026-11-21 10:00:00', Activity: '快件已签收，签收人：张三', Location: '' },
      { DateTime: '2026-11-21 08:00:00', Activity: '快件正在派送中，派送员：李四，电话：13800000000', Location: '' }] }), UNKNOWN, VANJ_EXPRESS);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['VANJ Express', '义乌万加国际物流']) expect(carrierIdFromName(name), name).toBe('vanj-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('vanj-express');
  });

  it('asks the tenant host with a GET as its tracking page does, and reads 运单不存在 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://vanjexpress.ytdns.net/AjaxHandler/AjaxHandler.ashx?action=getTrack&no=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'http://vanjexpress.ytdns.net/member/ViewTracking.aspx' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a waybill\'s rows newest first on their wall clocks, staged by the shared wording rules', () => {
    const result = parseYuntisoftReply(FOUND, UNKNOWN, VANJ_EXPRESS);
    expect(result).toMatchObject({ last_status_text: 'Shipment picked up', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'YIWU - CHINA', 'Shipment picked up'],
      ['2026-11-18T09:05:00', '义乌', '快件已揽收'],
      ['2026-11-17T17:30:12', undefined, '已下单'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
    expect(result.destination_country).toBe('US');
    expect(JSON.stringify(result)).not.toMatch(/1234567890|美国|运输中/u);
  });

  it('turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const rows = [
      { DateTime: '2026-11-17 17:30:12', Activity: '已下单', Location: '' },
      { DateTime: '2026-11-17 17:30:12', Activity: '已下单', Location: '' },
      { DateTime: '2026-11-18 09:05:00', Activity: '', Location: '义乌' },
      { DateTime: '2026-11-20 08:15:00', Activity: 'Shipment picked up', Location: 'YIWU - CHINA' },
    ];
    const result = parseYuntisoftReply(answer({ Status: '', TrackList: rows }), UNKNOWN, VANJ_EXPRESS);
    expect(result.events!.map((event) => event.description)).toEqual(['Shipment picked up', '已下单']);
  });

  it('finds the number asked among the waybill\'s numbers, and refuses a waybill for another', () => {
    const rows = [{ DateTime: '2026-11-20 08:15:00', Activity: 'Shipment picked up', Location: '' }];
    expect(parseYuntisoftReply(answer({ ReferenceNO: 'VJ123456', TrackingNumber: UNKNOWN, Status: '', TrackList: rows }), UNKNOWN, VANJ_EXPRESS).events).toHaveLength(1);
    expect(() => parseYuntisoftReply(answer({ ReferenceNO: 'VJ123456', Status: '', TrackList: rows }), UNKNOWN, VANJ_EXPRESS))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('never reads a failed, empty or malformed reply as not found', () => {
    const read = (body: string) => () => parseYuntisoftReply(body, UNKNOWN, VANJ_EXPRESS);
    expect(read(answer({}, { IsSuccess: false, Message: '系统繁忙' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(JSON.stringify({ IsSuccess: true, Data: [], Message: '请求成功', Code: 200 }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer({ TrackList: [{ DateTime: '2026-11-20 08:15:00', Activity: 'x', Location: '' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Status: '', TrackList: [{ DateTime: '/Date(1763600000000)/', Activity: 'x', Location: '' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Status: '', TrackList: [{ DateTime: '2026-02-30 08:15:00', Activity: 'x', Location: '' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Status: '', TrackList: [] }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Forbidden</html>', { status: 403 }));
    await expect(new YuntisoftTracker(VANJ_EXPRESS, { fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for, and refuses a host off the system', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYuntisoftNumber('vj-12 345', 'VANJ Express')).toBe('VJ-12345');
    expect(() => yuntisoftLookupUrl({ ...VANJ_EXPRESS, host: 'evil.example.com' }, UNKNOWN)).toThrow(TypeError);
    expect(yuntisoftLookupUrl({ ...VANJ_EXPRESS, host: 'slkd56.ytdns.net:5656' }, UNKNOWN))
      .toBe(`http://slkd56.ytdns.net:5656/AjaxHandler/AjaxHandler.ashx?action=getTrack&no=${UNKNOWN}`);
  });
});
