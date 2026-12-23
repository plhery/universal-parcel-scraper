import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CXC_CAPTCHA, CXC_PAGE, CXC_SEARCH, cxcCodeRefused, CxcExpressTracker, cxcMessages, cxcPicture, normalizeCxcNumber,
  parseCxcReply } from './adapter.js';
import { statusMap } from './status.js';

// A made-up number; the tracker's answers for it and for a wrong code, and a synthetic stream in the page's layout.
const UNKNOWN = 'TEST0000000001';
const READ_AT = Date.parse('2025-12-01T00:00:00Z');
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NOT_FOUND = text('not-found.txt');
const REFUSED = text('refused.txt');
const FOUND = text('found-synthetic.txt');
const PICTURE = readFileSync(new URL('./fixtures/captcha-y99h.png', import.meta.url));
const pictureReply = (id: string) => JSON.stringify({ code: 1, info: 'success', data: { captchaId: id, image: `data:image/png;base64,${PICTURE.toString('base64')}` } });
const track = (answer: Record<string, unknown>) => `event: track\ndata: ${JSON.stringify(answer)}\n\nevent: done\ndata: {"total":1,"success":1}\n\n`;
const found = (tracks: unknown[], extra: Record<string, unknown> = {}) =>
  track({ orderCode: UNKNOWN, code: 1, info: 'success', data: { orderCode: UNKNOWN, tracks }, ...extra });

/** A tracker that hands out numbered pictures and answers a search with the accepted code. */
function site(options: { body?: string; accepted?: string; picture?: string } = {}) {
  let served = 0;
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url), headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(CXC_PAGE);
    if (target === CXC_CAPTCHA) {
      expect(init?.method).toBe('GET');
      served += 1;
      return new Response(options.picture ?? pictureReply(`captcha${String(served).padStart(4, '0')}`), { headers: { 'Content-Type': 'application/json' } });
    }
    if (target === CXC_SEARCH) {
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({ orderCodes: [UNKNOWN], orderCode: UNKNOWN, captchaId: `captcha${String(served).padStart(4, '0')}` });
      if (body.captcha !== (options.accepted ?? 'y99h')) return new Response(REFUSED);
      return new Response(options.body ?? NOT_FOUND);
    }
    throw new Error(`unexpected request ${target}`);
  });
}

describe('CXC Express', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('takes the firm’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['CXC Express', 'CXC快遞中心有限公司', 'CXC Express Limited']) expect(carrierIdFromName(name), name).toBe('cxc-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('cxc-express');
    expect(parseTrackingInput(`https://cxc.hk/track?code=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'cxc-express' });
    expect(parseTrackingInput(`https://cxc.com.hk/track?code=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'cxc-express' });
    expect(normalizeCxcNumber(` ${UNKNOWN.toLowerCase()} `)).toBe(UNKNOWN);
    for (const other of ['AB12', 'ABCDEFGH', `${UNKNOWN},TEST0000000002`, 'TEST/0001', '1'.repeat(41)]) {
      expect(() => normalizeCxcNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the tracker’s answer for an unknown number as not found, and a wrong code as refused', () => {
    expect(cxcMessages(NOT_FOUND)).toEqual([
      { event: 'track', data: { orderCode: UNKNOWN, code: 5, info: 'unvalueable ordercode运单不存在，非法运单', data: { orderCode: UNKNOWN } } },
      { event: 'done', data: { total: 1, success: 0 } },
    ]);
    expect(() => parseCxcReply(NOT_FOUND, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(cxcCodeRefused(REFUSED)).toBe(true);
    expect(cxcCodeRefused(NOT_FOUND)).toBe(false);
    expect(() => parseCxcReply(REFUSED, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads the rows newest first on Hong Kong’s clock, once each, and labels a row without words', () => {
    const result = parseCxcReply(FOUND, UNKNOWN, READ_AT);
    expect(result.events!.map(({ time, local_time, description, provider_code, stage }) => [time, local_time, description, provider_code, stage])).toEqual([
      ['2025-11-21T15:42:10+08:00', '2025-11-21T15:42:10', '已簽收', '5', 'delivered'],
      ['2025-11-21T08:05:00+08:00', '2025-11-21T08:05:00', '已出場', '3', 'in_transit'],
      ['2025-11-20T18:30:00+08:00', '2025-11-20T18:30:00', '已入場', '2', 'in_transit'],
      ['2025-11-20T09:12:00+08:00', '2025-11-20T09:12:00', '已收件', '1', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2025-11-21T15:42:10', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/unipock|example\.jpg/);
    // A 回件 row after the delivery keeps it; a problem row leads.
    const afterwards = parseCxcReply(found([{ scanDate: '2025-11-21 15:00', scanTypeCode: 5, scanType: '已簽收' },
      { scanDate: '2025-11-22 10:00', scanTypeCode: 7, scanType: '回件出場' }]), UNKNOWN, READ_AT);
    expect(afterwards).toMatchObject({ current_stage: 'delivered', last_status_text: '回件出場' });
    expect(statusMap.gaps.map(({ code }) => code)).toEqual(['6', '7', '9', '10']);
    expect(parseCxcReply(found([{ scanDate: '2025-11-21 15:00', scanTypeCode: 4, scanType: '問題件' }]), UNKNOWN, READ_AT).current_stage).toBe('exception');
    // The older layout: the rows in info.info_plus.
    expect(parseCxcReply(track({ orderCode: UNKNOWN, code: 3, info: { info_plus: [{ date: '2025-11-20 09:12', status: 0, description: '' }] } }), UNKNOWN, READ_AT).events)
      .toEqual([{ time: '2025-11-20T09:12:00+08:00', time_zone: 'Asia/Hong_Kong', time_zone_basis: 'carrier', local_time: '2025-11-20T09:12:00',
        description: '未收件', provider_code: '0', stage: 'registered', stage_source: 'carrier_map' }]);
  });

  it('never reads a refusal, another number, a malformed or challenged reply as not found', () => {
    expect(() => parseCxcReply(found([]), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCxcReply(track({ orderCode: UNKNOWN, code: 4, info: '運單尚未下單' }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCxcReply(track({ orderCode: UNKNOWN, code: 6, info: '' }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCxcReply('event: error\ndata: {"code":429,"info":"busy"}\n\n', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseCxcReply('event: error\ndata: {"code":0,"info":"系統繁忙"}\n\n', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCxcReply(NOT_FOUND.replaceAll(UNKNOWN, 'TEST0000000002'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCxcReply('<html><title>Just a moment...</title></html>', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['', 'event: track\ndata: {oops\n\n', track({ orderCode: UNKNOWN, code: 1, data: {} }),
      found([{ scanDate: '2025-02-30 10:00', scanTypeCode: 1, scanType: 'x' }]), found([{ scanDate: '2025-11-20', scanTypeCode: 1, scanType: 'x' }]),
      found([{ scanDate: '2025-11-20 10:00', scanTypeCode: 'A', scanType: 'x' }]), found(['x'])]) {
      expect(() => parseCxcReply(body, UNKNOWN), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => cxcPicture('{"code":1,"data":{"captchaId":"x"}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => cxcPicture('{"code":429,"info":"request too frequent"}')).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
  });

  it('sends a code a second after its picture, as the tracker refuses a faster one', async () => {
    vi.useFakeTimers();
    let shown = 0;
    const answer = site(), fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === CXC_CAPTCHA) shown = Date.now();
      else if (Date.now() - shown < 600) return new Response(REFUSED);
      return answer(url, init);
    });
    const lookup = expect(new CxcExpressTracker({ fetcher, solveCaptcha: async () => 'y99h' }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    await vi.advanceTimersByTimeAsync(1_000);
    await lookup;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads a picture, posts the code with its id, and takes a new picture after a refused or unread code', async () => {
    vi.useFakeTimers();
    const fetcher = site();
    const answers = ['abc', 'zzzz', 'y99h'];
    const solveCaptcha = vi.fn(async (image: Uint8Array) => { expect(Buffer.from(image).equals(PICTURE)).toBe(true); return answers.shift()!; });
    const unknown = expect(new CxcExpressTracker({ fetcher, solveCaptcha }).fetch(` ${UNKNOWN} `)).rejects.toMatchObject({ kind: 'not_found' });
    await vi.advanceTimersByTimeAsync(2_000);
    await unknown;
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([CXC_CAPTCHA, CXC_CAPTCHA, CXC_SEARCH, CXC_CAPTCHA, CXC_SEARCH]);
    const found = expect(new CxcExpressTracker({ fetcher: site({ body: FOUND }), solveCaptcha: async () => 'y99h' }).fetch(UNKNOWN))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    await vi.advanceTimersByTimeAsync(1_000);
    await found;
  });

  it('gives up as a challenge after its pictures, and sends nothing for a bad number', async () => {
    vi.useFakeTimers();
    const fetcher = site({ accepted: 'none' });
    const lookup = expect(new CxcExpressTracker({ fetcher, solveCaptcha: async () => 'zzzz' }).fetch(UNKNOWN, { budgetMs: 60_000 }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await vi.advanceTimersByTimeAsync(4_000);
    await lookup;
    expect(fetcher.mock.calls.filter(([url]) => String(url) === CXC_SEARCH)).toHaveLength(4);
    const unused = vi.fn<typeof fetch>();
    const environment = { fetcher: unused, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null };
    for (const number of ['T1', 'TEST/0001', 'ABCDEFGH']) await expect(adapter(environment).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });
});
