import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { decryptLinkl, encryptLinkl, LinklTracker, openLinklData, parseLinklResults } from '../chijie-cross-border/linkl.js';
import { adapter, MAIDATONG } from './adapter.js';

// A made-up number; the tracker's key and its answer for that number, and synthetic results in the page's layout.
const UNKNOWN = 'TEST0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const KEY_REPLY = fixture('key.json');
const NOT_FOUND = fixture('not-found.json');
const sealedKey = (JSON.parse(KEY_REPLY) as { data: { k: string; s: string } }).data;
const KEY = decryptLinkl(sealedKey.k, sealedKey.s);
const FOUND = JSON.parse(fixture('found-synthetic.json')) as Array<Record<string, unknown>>;
const seal = (results: unknown) => JSON.stringify({ code: 0, data: encryptLinkl(gzipSync(JSON.stringify(results)).toString('base64'), KEY) });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const answering = (lookup: string) => vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url).endsWith('/whosyourdaddy') ? KEY_REPLY : lookup));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Maidatong', () => {
  it('takes the firm’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Maidatong International', '迈达通国际物流', '深圳市迈达通国际物流有限公司', 'Shenzhen Maidatong International Logistics']) expect(carrierIdFromName(name), name).toBe('maidatong');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('maidatong');
    expect(parseTrackingInput(`https://mdt.linkl.com.cn/tracking/result.html?nos=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'maidatong' });
  });

  it('asks the firm’s tenant and reads its entry without a waybill as not found', async () => {
    expect(openLinklData((JSON.parse(NOT_FOUND) as { data: string }).data, KEY)).toEqual([{ no: UNKNOWN, trackItems: [] }]);
    const fetcher = answering(NOT_FOUND);
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://mdt.linkl.com.cn/api/whosyourdaddy', 'GET'], ['https://mdt.linkl.com.cn/api/lmsservice/lmsWaybill/queryTracks', 'POST'],
    ]);
    const init = fetcher.mock.calls[1]![1]!;
    expect(init.headers).toMatchObject({ appType: 'TRACKING-PC', Referer: 'https://mdt.linkl.com.cn/tracking/result.html' });
    expect(JSON.parse(decryptLinkl(init.body as string, KEY))).toEqual({ noTypes: [0, 2], nos: [UNKNOWN] });
    await expect(adapter(environment(answering(NOT_FOUND))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first, and the waybill’s delivered state over them', async () => {
    const result = await adapter(environment(answering(seal(FOUND)))).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage])).toEqual([
      ['2025-11-21T08:00:00.000Z', '100', 'in_transit'], ['2025-11-20T08:00:00.000Z', '100', undefined], ['2025-11-18T08:00:00.000Z', '10', 'registered'],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2025-11-28T08:00:00.000Z', destination_country: 'US' });
    const delivered = [{ ...FOUND[0], waybill: { ...(FOUND[0]!.waybill as object), status: 200 } }];
    expect(parseLinklResults(MAIDATONG, delivered, UNKNOWN)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(() => parseLinklResults(MAIDATONG, [{ ...FOUND[0], no: 'TEST0000000002' }], UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('never reads a refusal, a malformed or challenged reply as not found, and sends nothing for a bad number', async () => {
    const run = (lookup: string) => new LinklTracker(MAIDATONG, { fetcher: answering(lookup) }).fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(run('{"code":500,"msg":"error"}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(run('{"code":0,"data":"bm90IHNlYWxlZA=="}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(run('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST/0001', 'ABCDEFG']) await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });
});
