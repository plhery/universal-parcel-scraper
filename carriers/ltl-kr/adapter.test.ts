import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LTL_KR_PAGE, ltlKrLookup, ltlKrStage, LtlKrTracker, normalizeLtlKrNumber, parseLtlKrReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'L903279099262';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (list: unknown, status: unknown = '100') => JSON.stringify({ status, data: { name: 'LTL', status: 0, status_text: null, express_status: 0,
  list, hgData: null, expressData: null } });
const row = (time: unknown, status: unknown, code: unknown, more: Record<string, unknown> = {}) => ({ type: 3, icon: 'ko', status,
  status_text: code, time, detail: '', fileUrl: null, ...more });

describe('LTL KR replies', () => {
  it("reads the public sample's rows newest first on their wall clocks, staged by their codes", () => {
    const result = parseLtlKrReply(found, NUMBER);
    expect(result.events).toEqual([
      { local_time: '2024-11-09T10:38:48', description: '[간선상차]물류터미널로 상품이 이동중입니다.', provider_code: 'in_transit',
        stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2024-11-05T14:00:06', description: '[집화처리]보내시는 고객님으로부터 상품을 인수받았습니다.', provider_code: 'at_pickup',
        stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', provider_code: 'in_transit',
      last_status_text: '[간선상차]물류터미널로 상품이 이동중입니다.', last_update: null, last_update_local: '2024-11-09T10:38:48',
      expected_delivery: null, events: result.events });
  });

  it("stages other codes by their English words, drops a row's detail and photo, and sorts rows the reply gives out of order", () => {
    const result = parseLtlKrReply(reply([
      row('2024-11-10 09:00:00', '[배송출발]고객님의 상품을 배송할 예정입니다.', 'out_for_delivery', { detail: 'Example detail', fileUrl: 'https://example.com/a.jpg' }),
      row('2024-11-10 15:20', '[배송완료]고객님의 상품이 배송완료 되었습니다.', 'delivered'),
      row('2024-11-10 15:20', '[배송완료]고객님의 상품이 배송완료 되었습니다.', 'delivered'),
      row('2024-11-04 08:00:00', 'Example warehouse scan', null, { icon: 'cn' }),
      row('2024-11-03 08:00:00', '', 'in_transit'),
    ]), NUMBER);
    expect(result.events!.map(({ local_time, provider_code, stage, stage_source }) => [local_time, provider_code ?? null, stage ?? null, stage_source ?? null]))
      .toEqual([
        ['2024-11-10T15:20:00', 'delivered', 'delivered', 'wording:language'],
        ['2024-11-10T09:00:00', 'out_for_delivery', 'out_for_delivery', 'wording:language'],
        ['2024-11-04T08:00:00', null, null, null],
      ]);
    expect(JSON.stringify(result)).not.toMatch(/Example detail|example\.com/);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2024-11-10T15:20:00' });
    expect(ltlKrStage('', '')).toBeNull();
  });

  it('reads an empty list as not found, another status as inconclusive and other replies as schema errors', () => {
    expect(() => parseLtlKrReply(missing, 'L000000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLtlKrReply(reply([row('2024-11-05 14:00:06', '', 'at_pickup')]), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLtlKrReply(JSON.stringify({ status: '500', data: { err_msg: 'Example error' } }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ status: 100, data: {} }), JSON.stringify({ status: '100' }), reply(null), reply({}),
      reply(['x']), reply(Array.from({ length: 401 }, () => row('2024-11-05 14:00:06', 'x', 'in_transit'))),
      reply([row('soon', 'x', 'in_transit')]), reply([row('2024-02-30 14:00:06', 'x', 'in_transit')]), reply([row(20241105, 'x', 'in_transit')])]) {
      expect(() => parseLtlKrReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes L and 7 to 15 letters and digits, as the page searches them, upper-cased', () => {
    expect(normalizeLtlKrNumber(' l903279099262 ')).toBe(NUMBER);
    expect(normalizeLtlKrNumber('LAB12345')).toBe('LAB12345');
    for (const other of ['903279099262', 'L123456', `L${'1'.repeat(16)}`, 'LABCDEFGH', 'L9032-7909', `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeLtlKrNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('LTL KR')).toBe('ltl-kr');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ltl-kr');
  });
});

describe('LTL KR tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer'), headers.get('accessid'), headers.get('accesskey')?.length])
        .toEqual([`https://ltl.kr/ltl-api/interfaces/api/searchInvoiceInfo?number=${NUMBER}`, 'GET', LTL_KR_PAGE, 'L00861243', 40]);
      return answer();
    });
    return { fetcher, tracker: new LtlKrTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks for the waybill as the page does and reads its answers', async () => {
    expect(ltlKrLookup(NUMBER)).toBe(`https://ltl.kr/ltl-api/interfaces/api/searchInvoiceInfo?number=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ status: 'in_transit' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(found));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'in_transit' });
  });

  it('reads refusals, limits, bot checks and other statuses as such', async () => {
    await expect(tracker(json('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('<title>Just a moment...</title>')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('', 404)).tracker.fetch(NUMBER, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('asks nothing for a number the page would not search', async () => {
    const { fetcher, tracker: ltl } = tracker(json(found));
    await expect(ltl.fetch('903279099262')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
