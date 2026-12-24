import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { hopNhatTrackingUrl, normalizeHopNhatNumber, parseHopNhat } from './parser.js';
import { hopNhatStage } from './status.js';

const SAMPLE = numbers.records[0]!.number;
const PARTNER = numbers.records[1]!.number;
const UNKNOWN = '893020080682251';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const found = fixture('found');
const partner = fixture('partner');
const missing = fixture('not-found');
const edited = (html: string, from: string | RegExp, to: string) => {
  const next = html.replace(from, to);
  if (next === html) throw new Error(`The page has no ${String(from)}`);
  return next;
};
const page = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const timeline = (html: string, number: string) => parseHopNhat(html, number).events!
  .map((event) => [event.time, event.location ?? null, event.stage ?? null, event.description]);

describe('Hợp Nhất Express', () => {
  it('asks for the tracking page of the whole number, without a session, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page(found));
    await expect(carrier(fetcher).track({ number: ` ${SAMPLE.slice(0, 5)} ${SAMPLE.slice(5)} ` })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(url).toBe(`https://hopnhat.com/track-and-trace/${SAMPLE}`);
    expect(url).toBe(hopNhatTrackingUrl(SAMPLE));
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'text/html', 'Accept-Language': 'vi' } });
    expect(new Headers(init.headers).has('Cookie')).toBe(false);
    await expect(carrier(fetcher).recognize!(SAMPLE)).resolves.toMatchObject({ known: true });
  });

  it('reads a delivered parcel newest first, each update an instant at the offset the page states, with its office town', () => {
    const result = parseHopNhat(found, SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Đã chuyển tới ông(bà) OANH vào lúc 15:49:00', last_update: '2019-11-04T15:49:00+07:00', expected_delivery: null });
    expect(timeline(found, SAMPLE)).toEqual([
      ['2019-11-04T15:49:00+07:00', null, 'delivered', 'Đã chuyển tới ông(bà) OANH vào lúc 15:49:00'],
      ['2019-11-01T13:26:00+07:00', 'HO CHI MINH', 'in_transit', 'Đã chuyển ra khỏi Tổ vận hành Ecom (HO CHI MINH) tới BUU DIEN TP HO CHI MINH (HO CHI MINH)'],
      ['2019-10-28T14:15:00+07:00', 'HO CHI MINH', 'in_transit', 'Tổ vận hành Ecom (HO CHI MINH) đã nhận được'],
      ['2019-10-25T06:35:00+07:00', 'SYDNEY AUSTRALIA', 'in_transit', 'Đã chuyển ra khỏi HNC AU - Sydney (SYDNEY AUSTRALIA) tới HO CHI MINH'],
      ['2019-10-24T10:25:00+07:00', 'SYDNEY AUSTRALIA', 'accepted', 'Nhận vào HNC AU - Sydney (SYDNEY AUSTRALIA)'],
    ]);
    expect(result).toMatchObject({ signed_by: 'OANH' });
    expect(result).not.toHaveProperty('shipment_number');
    expect(viewerText(result)).not.toContain('OANH');
    // The narrow screens' table repeats the timeline and is not read again; the masked names and dates are not kept.
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !event.local_time)).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('reads a partner number the tracker knows, with two updates on one day, and HNC\'s own waybill as the shipment\'s number', () => {
    expect(timeline(partner, PARTNER.toLowerCase()).slice(1, 3)).toEqual([
      ['2019-11-01T18:48:00+07:00', 'HA NOI', 'in_transit', 'Đã chuyển ra khỏi Tổ vận hành Ecom MB (HA NOI) tới BUU DIEN HA NOI (HA NOI)'],
      ['2019-11-01T17:57:00+07:00', 'HA NOI', 'in_transit', 'Tổ vận hành Ecom MB (HA NOI) đã nhận được'],
    ]);
    const result = parseHopNhat(partner, PARTNER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2019-11-04T15:54:00+07:00' });
    expect(result.events!.at(-1)).toMatchObject({ location: 'TEXAS', stage: 'accepted' });
    expect(result).toMatchObject({ shipment_number: '893041010202106' });
    // The name comes with a staff number: HNC's courier, not who took the parcel.
    expect(result).not.toHaveProperty('signed_by');
  });

  it('reads the not-found notice as not found, a shipment without updates as no history, and another number as a changed page', () => {
    expect(() => parseHopNhat(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHopNhat(found, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const empty = edited(found, /<div class="timeline-container mt-3 px-4 d-none d-md-block"[^>]*>[\s\S]*?<div class="timeline-container mt-3 px-4 d-block d-md-none"/,
      '<div class="timeline-container mt-3 px-4 d-none d-md-block"></div><div class="timeline-container mt-3 px-4 d-block d-md-none"');
    expect(() => parseHopNhat(empty, SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses pages it cannot read', () => {
    const bodies = [
      '<html><body></body></html>',
      edited(found, /15:49 \(UTC&#x2B;07:00\)/, '15:49'),
      edited(found, /15:49 \(UTC&#x2B;07:00\)/, '25:49 (UTC&#x2B;07:00)'),
      edited(found, '04 th&#xE1;ng 11, 2019', '31 th&#xE1;ng 11, 2019'),
      edited(found, /(<div class="timeline-status"[^>]*>)[^<]+/, '$1'),
      edited(found, /(<div class="col-7"[^>]*>)\d{15}/, '$1'),
    ];
    for (const body of bodies) expect(() => parseHopNhat(body, SAMPLE), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHopNhat('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>', SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('takes letters and digits with a digit, and treats a limit or another HTTP answer as such', async () => {
    expect(normalizeHopNhatNumber(' 1z6r 189y 0365 0175 07 ')).toBe(PARTNER);
    for (const number of ['ABCDEFGH', '12345', `${SAMPLE},${UNKNOWN}`, '9306/0000', '1'.repeat(31)]) {
      await expect(carrier(vi.fn<typeof fetch>()).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(missing))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page(missing))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(page('', 429))).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 404]) {
      const failing = vi.fn<typeof fetch>().mockResolvedValue(page('', status));
      await expect(carrier(failing).track({ number: SAMPLE }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });

  it('stages the updates the tracker writes by their wording, whatever the office or name', () => {
    expect(hopNhatStage('Nhận vào HNC US - Texas (TEXAS)')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(hopNhatStage('Đã chuyển ra khỏi Tổ vận hành Ecom MB (HA NOI) tới BUU DIEN HA NOI (HA NOI)')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(hopNhatStage('Tổ vận hành Ecom MB (HA NOI) đã nhận được')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(hopNhatStage('Đã chuyển tới ông(bà) NGUYEN VAN A vào lúc 09:12:00')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(hopNhatStage('Đã chuyển tới')).not.toEqual({ stage: 'delivered', source: 'carrier_map' });
  });
});
