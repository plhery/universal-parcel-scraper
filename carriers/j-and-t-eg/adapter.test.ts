import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, J_AND_T_EG_API } from './adapter.js';
import { normalizeJAndTEgNumber, parseJAndTEg } from './parser.js';
import { jAndTEgStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'JEG399999999980';
const DIGITS = '0000';
const WINTER = Date.parse('2026-01-15T10:00:00Z');
const SUMMER = Date.parse('2026-07-15T10:00:00Z');

type Row = Record<string, unknown>;
type Reply = Row & { data: (Row & { details: Row[] })[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const site = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const refusal = (code: number, msg = 'refused') => ({ code, msg, data: null, succ: false, fail: true });

describe('J&T Express Egypt HTTP adapter', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: SUMMER }); });
  afterEach(() => { vi.useRealTimers(); });

  it('posts the whole waybill with the phone digits, in Egypt’s offset of the day', async () => {
    const fetcher = site(() => reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const tracker = adapter({ fetcher, recorder, userAgent: 'SyntheticHost/1.0', env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number: ' jeg 3999-9999-9980 ', phoneDigits: DIGITS }))
      .resolves.toMatchObject({ current_stage: 'delivered', delivered_at: '2026-06-04T15:20:11+03:00' });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(J_AND_T_EG_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: {
      'Content-Type': 'application/json;charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0', language: 'EN', timezone: 'GMT+3',
    } });
    expect(JSON.parse(String(init.body))).toEqual({ waybillNo: [NUMBER], langType: 'EN', last4Num: DIGITS });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'j-and-t-eg', step: 'direct', outcome: 'ok' }));

    vi.setSystemTime(WINTER);
    await tracker.track({ number: NUMBER, phoneDigits: DIGITS });
    expect((fetcher.mock.calls[1]![1]!.headers as Record<string, string>).timezone).toBe('GMT+2');
  });

  it('reads the scans as instants in the zone asked and shows them in Egypt’s time', () => {
    const result = parseJAndTEg(fixture('delivered'), NUMBER, 180);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Signed',
      signed_by: 'Sample Recipient', receiver_name: 'Sample Recipient' });
    expect(result.events!.map(({ time, stage }) => [time, stage])).toEqual([
      ['2026-06-04T15:20:11+03:00', 'delivered'], ['2026-06-04T10:02:45+03:00', 'out_for_delivery'],
      ['2026-06-03T17:44:02+03:00', 'failed_attempt'], ['2026-06-03T11:15:30+03:00', 'out_for_delivery'],
      ['2026-06-02T23:59:59+03:00', 'in_transit'], ['2026-06-01T18:30:00+03:00', 'accepted'], ['2026-06-01T09:00:00+03:00', 'registered'],
    ]);
    expect(result.events![1]).toMatchObject({ description: 'Delivering (Sample Courier, 01000000000)', location: 'Sample City, Sample Governorate', provider_code: '5' });
    // The same clocks asked for in winter's offset are an hour later, still shown in the summer time of the scan.
    expect(parseJAndTEg(fixture('delivered'), NUMBER, 120).events![0]!.time).toBe('2026-06-04T16:20:11+03:00');
  });

  it('asks for the phone digits without a request, and says when the tracker refuses them', async () => {
    const fetcher = site(() => reply(refusal(1350200268)));
    for (const phoneDigits of [undefined, '', '12', '12345', 'abcd']) {
      await expect(carrier(fetcher).track({ number: NUMBER, phoneDigits })).rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(carrier(fetcher).track({ number: NUMBER, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
  });

  it('keeps an unknown waybill, another waybill’s answer, refused parameters, a moved route and a page apart', async () => {
    const other = fixture('delivered');
    other.data[0]!.keyword = 'JEG399999999981';
    const listed = fixture('delivered');
    listed.data[0]!.details = [];
    for (const [answer, expected] of [
      [() => reply(fixture('not-found')), { kind: 'not_found' }],
      [() => reply(other), { kind: 'indeterminate' }],
      [() => reply(listed), { kind: 'indeterminate', reason: 'listed' }],
      [() => reply(refusal(999001030)), { kind: 'schema' }],
      [() => reply(refusal(1, 'system busy')), { kind: 'indeterminate' }],
      [() => reply('', { status: 404 }), { kind: 'transport' }],
      [() => reply('', { status: 302, headers: { Location: '/' } }), { kind: 'transport' }],
      [() => reply('<html><title>Just a moment</title></html>'), { kind: 'challenge' }],
      [() => reply('{"code":'), { kind: 'schema' }],
    ] as const) {
      await expect(carrier(site(answer)).track({ number: NUMBER, phoneDigits: DIGITS })).rejects.toMatchObject(expected);
    }
  });

  it('tries a lookup that does not reach the site once more', async () => {
    let calls = 0;
    const fetcher = site(() => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return reply(fixture('delivered'));
    });
    await expect(carrier(fetcher).track({ number: NUMBER, phoneDigits: DIGITS })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(calls).toBe(2);
  });

  it('takes only the waybills the tracking page takes, and names them', async () => {
    for (const number of ['JEG39999999998', 'JEG3999999999801', 'JTE399999999980', '399999999980']) {
      expect(() => normalizeJAndTEgNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'j-and-t-eg', confidence: 'high' });
    const answer = await createTracker({ providers: [], fetcher: site(() => reply(fixture('delivered'))) }).track({ number: NUMBER, phoneDigits: DIGITS });
    expect(answer).toMatchObject({ carrier: 'j-and-t-eg', source: 'j-and-t-eg', result: { current_stage: 'delivered' } });
  });

  it('stages the labels its sister trackers use, and leaves the rest to the shared wording rules', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(jAndTEgStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      expect(jAndTEgStage(`${wording} (Sample Courier)`), wording).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'j-and-t-eg', description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    expect(jAndTEgStage('Out for delivery')).toMatchObject({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(jAndTEgStage('Sample label')).toBeNull();
  });
});
