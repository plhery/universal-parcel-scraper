import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TIANZHENG_ORIGIN, TianzhengTracker } from './adapter.js';
import { normalizeTianzhengNumber, parseTianzheng } from './parser.js';
import { statusMap, tianzhengStage, tianzhengStatusStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// ParcelPanel's public sample, the DPD UK parcel number its record names, and a number the tracker does not hold.
const NUMBER = 'TZTEU0000014323YQ';
const DPD_UK = '13499301206384';
const UNKNOWN = 'QQZZ12345';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const record = (change: (xml: string) => string = (xml) => xml) => change(fixture('record.xml'));
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });

describe('Tianzheng International Freight tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(record()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new TianzhengTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' tzteu 0000-0143-23yq ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://zstz.kingtrans.cn/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${TIANZHENG_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${TIANZHENG_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'tianzheng', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample on wall clocks, signed for by the record, with DPD UK to deliver', () => {
    const result = parseTianzheng(record(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Item was released from customs.', last_update: null, last_update_local: '2020-10-21T21:20:40',
      expected_delivery: null, service_name: 'EUR', destination_country: 'GB', delivery_carrier: 'dpd-uk', delivery_tracking_number: DPD_UK });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2020-10-21T21:20:40', 'Item was released from customs.', 'PL', 'in_transit'],
      ['2020-10-16T10:42:00', 'Item is awaiting customs clearance.', 'PL', 'customs'],
      ['2020-10-09T10:20:43', 'Item is being presented to customs.', 'PL', 'customs'],
      ['2020-10-05T07:10:49', 'Item arrived at destination.', 'CN', 'in_transit'],
      ['2020-09-30T15:45:00', 'Item is ready for departure.', 'CN', 'in_transit'],
      ['2020-09-26T09:10:00', 'Item departed from origin.', 'CN', 'in_transit'],
      ['2020-09-22T17:30:00', 'Item is in transit.', 'CN', 'in_transit'],
      ['2020-09-18T10:00:00', 'Item inbound in sorting center.', 'CN', 'accepted'],
    ]);
  });

  it('takes the rows\' stage when the record names no state the map lists', () => {
    for (const status of ['', '110', '999']) {
      const result = parseTianzheng(record((body) => body.replace('trackstatus="200"', `trackstatus="${status}"`)), NUMBER);
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    }
  });

  it("keeps a courier's contact in the row, but not the customer's reference, the corporate waybill or the weight", () => {
    const result = parseTianzheng(record((body) => body.replace('refernum="0000000000000000"', 'refernum="ORDERREF0000000001"')
      .replace('corpbillid="EYT0000000000SZ"', 'corpbillid="CORPBILL000000001"').replace('rweight="4.000"', 'rweight="9.876"')
      .replace('place="PL" intro="Item was released from customs."', 'place="PL" intro="Out for delivery, 派送员：Synthetic Courier，电话 13800000000"')), NUMBER);
    expect(result.events![0]).toMatchObject({ description: 'Out for delivery, 派送员：Synthetic Courier，电话 13800000000', stage: 'out_for_delivery' });
    expect(JSON.stringify(result)).not.toMatch(/ORDERREF|CORPBILL|9\.876|tablechanneltransid/);
  });

  it('names DPD UK only for a DPD UK parcel number under its tracking page, and the carrier of a number in its own layout', () => {
    const partner = (change: (xml: string) => string) => {
      const result = parseTianzheng(record(change), NUMBER);
      return [result.delivery_carrier, result.delivery_tracking_number];
    };
    const trackurl = (url: string) => (body: string) => body.replace(/trackurl="[^"]*"/, `trackurl="${url}"`);
    const transbillid = (value: string) => (body: string) => body.replace(`transbillid="${DPD_UK}"`, `transbillid="${value}"`);
    expect(partner(trackurl('https://track.dpd.co.uk/parcels/'))).toEqual(['dpd-uk', DPD_UK]);
    for (const url of ['', 'https://www.dpd.com/', 'https://dpd.co.uk.example.invalid/', 'javascript:alert(1)']) {
      expect(partner(trackurl(url)), url).toEqual([undefined, DPD_UK]);
    }
    expect(partner(transbillid('1Z0000000000000000'))).toEqual(['ups', '1Z0000000000000000']);
    for (const value of ['', NUMBER, 'https://example.invalid/x']) {
      expect(partner(transbillid(value)), value).toEqual([undefined, undefined]);
    }
  });

  it("follows DPD UK's number the record holds to the waybill", () => {
    expect(parseTianzheng(record(), DPD_UK)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered',
      delivery_carrier: 'dpd-uk', delivery_tracking_number: DPD_UK });
    expect(() => parseTianzheng(record(), 'TZTEU0000000000YQ')).toThrow('another number');
  });

  it('reads a track without a partner number as not found and an empty record as a lost session', () => {
    expect(() => parseTianzheng(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTianzheng(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTianzheng(fixture('empty.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTianzheng(record((body) => body.replace(/<trackitem [^>]*\/>\s*/g, '')), NUMBER)).toThrow(NoHistoryError);
    expect(() => parseTianzheng(record((body) => body.replace('sdate="2020-10-21 21:20:40" manual', 'sdate="2020-10-32 21:20:40" manual')), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(record())) => new TianzhengTracker({
      fetcher: vi.fn<typeof fetch>().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
    }).fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(page(undefined, null))).rejects.toMatchObject({ kind: 'schema', message: expect.stringContaining('no tracking session') });
    await expect(run(page(fixture('list.html').replace(NUMBER, UNKNOWN)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(page('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(new Response('', { status: 302, headers: { location: '/login' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(page(), xml(fixture('empty.xml')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(page(), xml('<html><title>访问受限</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(page(), xml(fixture('not-found.xml').replace(UNKNOWN, NUMBER)))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(record()));
    await expect(new TianzhengTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ delivery_carrier: 'dpd-uk' });
    expect(flaky).toHaveBeenCalledTimes(3);
  });

  it('takes a waybill as letters and digits, without a request for anything else', async () => {
    expect(normalizeTianzhengNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['TZT01', 'TZTEUABCDEFG', `TZT${'1'.repeat(40)}`, 'TZTEU0000/014323YQ']) {
      expect(() => normalizeTianzhengNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new TianzhengTracker({ fetcher }).fetch('TZT01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new TianzhengTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'tianzheng', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('records every wording of the sample and the record\'s state', () => {
    const listed = new Set(statuses.entries.map((entry) => entry.wording));
    expect([...record().matchAll(/<trackitem [^>]*intro="([^"]*)"/g)].map((match) => match[1]).filter((wording) => !listed.has(wording!))).toEqual([]);
    expect(tianzhengStatusStage('200')).toBe('delivered');
    expect(tianzhengStatusStage('110')).toBeUndefined();
    expect(tianzhengStage('Item is awaiting customs clearance.')).toEqual({ stage: 'customs', source: 'carrier_map' });
    expect(tianzhengStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(tianzhengStage('已入仓')).toBeNull();
    expect(statusMap.stage('200', '签收')).toBe('delivered');
    expect(statusMap.stage(null, 'item inbound in sorting center.')).toBe('accepted');
    expect(statusMap.gaps).toEqual([]);
  });
});
