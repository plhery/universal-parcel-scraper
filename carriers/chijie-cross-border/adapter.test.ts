import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CHIJIE } from './adapter.js';
import { decryptLinkl, encryptLinkl, LinklTracker, normalizeLinklNumber, openLinklData, parseLinklResults } from './linkl.js';

// A made-up number; the tracker's key and its answer for that number, and synthetic results in the page's layout.
const UNKNOWN = 'TEST0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const KEY_REPLY = fixture('key.json');
const NOT_FOUND = fixture('not-found.json');
const sealedKey = (JSON.parse(KEY_REPLY) as { data: { k: string; s: string } }).data;
const KEY = decryptLinkl(sealedKey.k, sealedKey.s);
const FOUND = JSON.parse(fixture('found-synthetic.json')) as Array<Record<string, unknown>>;
const seal = (results: unknown) => JSON.stringify({ code: 0, data: encryptLinkl(gzipSync(JSON.stringify(results)).toString('base64'), KEY) });
const withWaybill = (waybill: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  [{ ...FOUND[0], waybill: { ...(FOUND[0]!.waybill as object), ...waybill }, ...extra }];
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const answering = (lookup: string) => vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url).endsWith('/whosyourdaddy') ? KEY_REPLY : lookup));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chijie Cross-border', () => {
  it('takes the firm’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Chijie Cross-border', '驰捷跨境', '驰捷跨境电商物流（江西）有限公司']) expect(carrierIdFromName(name), name).toBe('chijie-cross-border');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('chijie-cross-border');
    expect(parseTrackingInput(`https://cjkj.linkl.com.cn/tracking/result.html?nos=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'chijie-cross-border' });
  });

  it('opens the session key, seals the query as the page does and reads an entry without a waybill as not found', async () => {
    expect(KEY).toHaveLength(16);
    expect(openLinklData((JSON.parse(NOT_FOUND) as { data: string }).data, KEY)).toEqual([{ no: UNKNOWN, trackItems: [] }]);
    const fetcher = answering(NOT_FOUND);
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://cjkj.linkl.com.cn/api/whosyourdaddy', 'GET'], ['https://cjkj.linkl.com.cn/api/lmsservice/lmsWaybill/queryTracks', 'POST'],
    ]);
    const init = fetcher.mock.calls[1]![1]!;
    expect(init.headers).toMatchObject({ appType: 'TRACKING-PC', 'Content-Type': 'application/json' });
    expect(JSON.parse(decryptLinkl(init.body as string, KEY))).toEqual({ noTypes: [0, 2], nos: [UNKNOWN] });
    await expect(adapter(environment(answering(NOT_FOUND))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first as instants, with the destination, the estimate and the delivering carrier’s number', async () => {
    const result = await adapter(environment(answering(seal(FOUND)))).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2025-11-21T08:00:00.000Z', 'Departed from origin facility', 'Hong Kong', '100', 'in_transit'],
      ['2025-11-20T08:00:00.000Z', '货物已入仓', 'Nanchang', '100', undefined],
      ['2025-11-18T08:00:00.000Z', 'Shipment information received', undefined, '10', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2025-11-21T08:00:00.000Z',
      expected_delivery: '2025-11-28T08:00:00.000Z', destination_country: 'US', delivery_tracking_number: 'TEST0000000099' });
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('takes the waybill’s delivered and exception states over the rows', () => {
    const delivered = parseLinklResults(CHIJIE, withWaybill({ status: 200, info: { deliverTime: 1763798400000 } }), UNKNOWN);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2025-11-22T08:00:00.000Z', expected_delivery: null });
    expect(parseLinklResults(CHIJIE, withWaybill({ status: 230 }), UNKNOWN)).toMatchObject({ current_stage: 'exception' });
  });

  it('hands on no transfer number that is missing, malformed, the waybill’s own or the number asked', () => {
    for (const trackNo of ['', null, 'N/A', 'pending', {}, UNKNOWN, 'test-0000000001']) {
      expect(parseLinklResults(CHIJIE, withWaybill({ trackNo }), UNKNOWN), String(trackNo)).not.toHaveProperty('delivery_tracking_number');
    }
    expect(parseLinklResults(CHIJIE, withWaybill({ waybillNo: 'TEST0000000002', trackNo: UNKNOWN }), UNKNOWN)).not.toHaveProperty('delivery_tracking_number');
    expect(() => parseLinklResults(CHIJIE, withWaybill({}, { trackItems: [] }), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', deliveryTrackingNumber: 'TEST0000000099' }));
  });

  it('reads a waybill found by its transfer number, and nothing for another number', () => {
    const transfer = withWaybill({ waybillNo: 'TEST0000000002', trackNo: UNKNOWN });
    expect(parseLinklResults(CHIJIE, transfer, UNKNOWN).events).toHaveLength(3);
    expect(() => parseLinklResults(CHIJIE, withWaybill({ waybillNo: 'TEST0000000002', trackNo: '' }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLinklResults(CHIJIE, [{ ...FOUND[0], no: 'TEST0000000002' }], UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLinklResults(CHIJIE, withWaybill({}, { trackItems: [] }), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a refusal, a malformed, sealed-wrong or challenged reply as not found', async () => {
    const run = (lookup: string) => new LinklTracker(CHIJIE, { fetcher: answering(lookup) }).fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(run('{"code":500,"msg":"error"}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(run('{"code":0,"data":"bm90IHNlYWxlZA=="}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(JSON.stringify({ code: 0, data: encryptLinkl('not gzip', KEY) }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    expect(() => parseLinklResults(CHIJIE, [{ no: UNKNOWN, trackItems: [{ time: 1763712000000, description: 'x' }] }], UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLinklResults(CHIJIE, withWaybill({}, { trackItems: [{ time: 'yesterday', description: 'x' }] }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the lookup being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Bad Gateway', { status: 502 }));
    await expect(new LinklTracker(CHIJIE, { fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeLinklNumber(CHIJIE, 'cj-123 456')).toBe('CJ-123456');
  });
});
