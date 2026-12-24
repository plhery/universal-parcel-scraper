import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, sbsTrackingUrl } from './adapter.js';
import { normalizeSbsNumber, parseSbs } from './parser.js';
import { sbsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Archived lookups on SBS Sokuhai's tracker, read when they were captured; the not-found page's number is invented.
const DELIVERED = '0518880209632';
const DELIVERED_AT = Date.parse('2026-01-28T05:24:07Z');
const OUT = '0494180806851';
const OUT_AT = Date.parse('2023-11-06T06:15:56Z');
const SENT = '0518840515900';
const SENT_AT = Date.parse('2025-09-17T19:53:40Z');
const UNKNOWN = '0000000000019';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.html');
const out = () => text('out-for-delivery.html');
const sent = () => text('sent.html');
const missing = () => text('not-found.html');
const input = (page: string, name: string, value: string) => page.replace(new RegExp(`(<input name="${name}" type="text" )(?:value="[^"]*" )?`), `$1value="${value}" `);

async function at<T>(now: number, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ now, toFake: ['Date'] });
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

describe('SBS Sokuhai numbers', () => {
  it('takes ten to twenty digits', () => {
    expect(normalizeSbsNumber(' 0518-8802-09632 ')).toBe(DELIVERED);
    expect(normalizeSbsNumber('０５１８８８０２０９６３２')).toBe(DELIVERED);
    for (const other of ['ABC', '123456789', '1'.repeat(21), '0518880209632A', '']) {
      expect(() => normalizeSbsNumber(other), other).toThrow('ten to twenty digits');
    }
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => html(delivered()));
    await expect(carrier(fetcher).track({ number: 'ABC' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('SBS Sokuhai tracking', () => {
  it('asks the detail page for the one number', async () => {
    const fetcher = replying(() => html(delivered()));
    await at(DELIVERED_AT, () => carrier(fetcher).track({ number: DELIVERED }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://www.saqura-web.com/SBS_LTRC/KF_5020.aspx?IraNo=${DELIVERED}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(sbsTrackingUrl(DELIVERED)).toBe(fetcher.mock.calls[0]![0]);
    expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }))
      .toMatchObject({ id: 'sbs-sokuhai', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the steps newest first on Tokyo’s clock, with their offices, and leaves the offices’ details unread', async () => {
    const result = parseSbs(delivered(), DELIVERED, DELIVERED_AT);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '配達完了しています(置配)', last_update: '2026-01-23T16:48:00+09:00', expected_delivery: null, timezone: 'Asia/Tokyo',
      delivery_note: '玄関ドア前',
      events: [
        { time: '2026-01-23T16:48:00+09:00', description: '配達(置配(玄関ドア前))', location: 'TM摂津1', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-01-23T09:57:00+09:00', description: '持出', location: 'TM摂津1', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-01-23T05:11:00+09:00', description: '到着', location: 'TM摂津1', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-01-21T15:18:00+09:00', description: '集荷(置き発送(玄関ドア前))', location: '千葉支店', stage: 'accepted', stage_source: 'carrier_map' },
      ],
    });
    await expect(at(DELIVERED_AT, () => carrier(replying(() => html(delivered()))).track({ number: DELIVERED }))).resolves.toEqual(result);
    expect(viewerText(result)).not.toContain('配達(置配(玄関ドア前))');
    expect(parseSbs(input(delivered(), 'txtHaitatu', '配達'), DELIVERED, DELIVERED_AT)).not.toHaveProperty('delivery_note');
    const detailed = input(input(delivered(), 'txtMhaiAdd1', '大阪府摂津市'), 'txtMhaiTel', '06-0000-0000');
    expect(JSON.stringify(parseSbs(detailed, DELIVERED, DELIVERED_AT))).not.toMatch(/摂津市|06-0000|株式会社/);
  });

  it('reads the parcel’s status over its newest step', () => {
    expect(parseSbs(out(), OUT, OUT_AT)).toEqual({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: '配達中です', last_update: '2023-11-06T09:07:00+09:00', expected_delivery: null, timezone: 'Asia/Tokyo',
      events: [{ time: '2023-11-06T09:07:00+09:00', description: '持出', location: '川越デポ', stage: 'out_for_delivery', stage_source: 'carrier_map' }],
    });
    expect(parseSbs(sent(), SENT, SENT_AT)).toMatchObject({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'お荷物が発送されました',
      last_update: '2025-09-17T21:31:00+09:00',
      events: [{ time: '2025-09-17T21:31:00+09:00', description: '集荷(発送)', location: 'LAWSONスマリ', stage: 'accepted', stage_source: 'carrier_map' }],
    });
  });

  it('dates a step in the latest year that does not put it after the read', () => {
    // A history keeps two months: November's out-for-delivery step read in January is last year's.
    expect(parseSbs(out(), OUT, Date.parse('2024-01-03T00:00:00Z')).last_update).toBe('2023-11-06T09:07:00+09:00');
    expect(parseSbs(delivered(), DELIVERED, Date.parse('2027-01-10T00:00:00Z')).last_update).toBe('2026-01-23T16:48:00+09:00');
    // A step up to a day ahead of the read, as a clock set slightly fast, stays in the year read.
    expect(parseSbs(delivered(), DELIVERED, Date.parse('2026-01-23T00:00:00Z')).last_update).toBe('2026-01-23T16:48:00+09:00');
    // 29 February is the latest leap year's.
    const leap = parseSbs(input(sent(), 'txtShuYmd', '02月29日 10時00分'), SENT, Date.parse('2025-03-01T00:00:00Z'));
    expect(leap.last_update).toBe('2024-02-29T10:00:00+09:00');
  });

  it('stages another wording by the shared rules or not at all, and then takes the newest staged step', () => {
    const page = input(input(delivered(), 'txtNewtype', '合成の状態'), 'txtHaitatu', '合成の手順');
    const result = parseSbs(page, DELIVERED, DELIVERED_AT);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', last_status_text: '合成の状態' });
    expect(result.events?.[0]).toEqual({ time: '2026-01-23T16:48:00+09:00', description: '合成の手順', location: 'TM摂津1' });
    expect(sbsStage('合成の状態')).toBeNull();
    // Steps of one minute keep the later step first.
    const tied = parseSbs(input(delivered(), 'txtChiYmd', '01月23日 05時11分'), DELIVERED, DELIVERED_AT);
    expect(tied.events?.map((event) => event.description).slice(1, 3)).toEqual(['持出', '到着']);
  });

  it('reads a status without steps as a summary', () => {
    const page = input(input(sent(), 'txtShuYmd', ''), 'txtSyuka', '');
    expect(parseSbs(page, SENT, SENT_AT)).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'お荷物が発送されました',
      last_update: null, expected_delivery: null, timezone: 'Asia/Tokyo', summary_only: true, events: [],
    });
  });

  it('reads the page’s answer for a number it does not find as not found', async () => {
    const fetcher = replying(() => html(missing()));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseSbs(missing(), UNKNOWN)).toThrow(NotFoundError);
  });

  it('keeps a moved page, a firewall page, a rate limit and an outage apart from a missing parcel', async () => {
    const cases: [Response, string][] = [
      [html('', { status: 302, headers: { Location: '/SBS_LTRC/Error.aspx' } }), 'transport'],
      [html('<html><head><title>404 - File or directory not found.</title></head></html>', { status: 404 }), 'transport'],
      [html('<html><title>Access Denied</title></html>', { status: 403 }), 'challenge'],
      [html('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [html('', { status: 500 }), 'indeterminate'],
      [html('', { status: 503 }), 'maintenance'],
      [html('<html><head><title>Request Rejected</title></head><body>The requested URL was rejected.</body></html>'), 'challenge'],
      [html('<html><body><h2>Server Error in \'/SBS_LTRC\' Application.</h2></body></html>'), 'schema'],
      [html(''), 'schema'],
      // The page repeats another number than the one asked.
      [html(missing()), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(at(DELIVERED_AT, () => carrier(replying(() => response.clone())).track({ number: DELIVERED })), kind).rejects.toMatchObject({ kind });
    }
  });

  it('leaves another number and a changed page open or failed, never found', () => {
    expect(() => parseSbs(input(delivered(), 'txtIraNo', '0518880209633'), DELIVERED, DELIVERED_AT)).toThrow('another number');
    expect(() => parseSbs(input(delivered(), 'txtIraNo', ''), DELIVERED, DELIVERED_AT)).toThrow('without the number asked');
    expect(() => parseSbs(input(delivered(), 'txtNewtype', ''), DELIVERED, DELIVERED_AT)).toThrow('without a status');
    expect(() => parseSbs(delivered().replace('<input name="txtArrYmd"', '<input name="txtArrDate"'), DELIVERED, DELIVERED_AT)).toThrow('without its steps');
    expect(() => parseSbs(delivered().replace('</form>', '<input name="txtNewtype" type="text" value="配達中です" /></form>'), DELIVERED, DELIVERED_AT)).toThrow('repeated fields');
    expect(() => parseSbs(input(delivered(), 'txtArrYmd', '13月01日 10時00分'), DELIVERED, DELIVERED_AT)).toThrow('invalid step');
    expect(() => parseSbs(input(delivered(), 'txtArrYmd', '01月23日'), DELIVERED, DELIVERED_AT)).toThrow('invalid step');
    expect(() => parseSbs(input(delivered(), 'txtArrival', ''), DELIVERED, DELIVERED_AT)).toThrow('invalid step');
    expect(() => parseSbs(input(delivered(), 'txtNewtype', '該当する番号が見つかりません。'), DELIVERED, DELIVERED_AT)).toThrow('does not find');
  });
});

describe('SBS Sokuhai status map', () => {
  it('stages every wording it lists, and the app reads it', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(sbsStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'sbs-sokuhai', providerCode: null, description: '持出' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'sbs-sokuhai', providerCode: null, description: '合成の状態' })).toEqual({ kind: 'unknown' });
  });
});
