import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, gulfPageUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { gulfWaybill, parseGulfAir } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const READ_AT = Date.parse('2026-12-22T12:00:00Z');
const page = readFileSync(new URL('./fixtures/split.html', import.meta.url), 'utf8');
/** The page of one part, its rows newest first, each "50 pieces at 1400.0 kilos **departed** on flight …" and its day. */
const history = (rows: readonly (readonly [string, string])[], summary = 'Departed on flight') => `
<table class="summary"><tr class='d0'><td>${WAYBILL}</td><td>1</td><td>${summary}</td><td>GF135</td><td>04NOV</td><td>BAH</td></tr></table>
<table class="detailhdr"><tr><td>Status History - Part 1 of Shipment ${WAYBILL}</td><td>Date</td></tr></table>
<table class="detail">${rows.map(([text, day]) => `<tr><td>${text.replace(/\*\*(.+?)\*\*/, '<b>$1</b>')}</td><td>${day}</td></tr>`).join('\n')}</table>`;
const none = (waybill: string) => history([[`other info: Could not find AWB ${waybill}`, '']], 'Unknown Status Code')
  .replace('GF135', `Could not find AWB ${waybill}`).replaceAll(WAYBILL, waybill);
const read = (rows: readonly (readonly [string, string])[], readAt = READ_AT) => parseGulfAir(history(rows), WAYBILL, readAt);
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Gulf Air Cargo air waybills', () => {
  it('reads a waybill that changed planes in Bahrain, without its bookings', () => {
    const result = parseGulfAir(page, WAYBILL, READ_AT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null, last_update_local: '2026-11-05', weight_kg: 1219,
      last_status_text: '10 pieces at 230.0 kilos departed on flight GF512 on 05NOV from Bahrain, Bahrain to Dubai, United Arab Emirates' });
    expect(result.events).toHaveLength(16);
    expect(result.events!.some((event) => /booking|other info/.test(event.description!))).toBe(false);
    // The flight of the 4th landed after midnight, and the goods were taken in again for the next one.
    expect(result.events!.slice(-6).map((event) => [event.local_time, event.provider_code, event.location, event.stage])).toEqual([
      ['2026-11-05T04:47:00', 'freight and documents received from shipper', 'Bahrain, Bahrain', 'in_transit'],
      ['2026-11-05T04:26:00', 'received on flight', 'Bahrain, Bahrain', 'in_transit'],
      ['2026-11-04', 'departed', 'Delhi, India', 'in_transit'],
      ['2026-11-04', 'manifested', 'Delhi, India', 'in_transit'],
      ['2026-11-04', 'prepared for loading', 'Delhi, India', 'in_transit'],
      ['2026-11-04T14:40:00', 'freight and documents received from shipper', 'Delhi, India', 'accepted'],
    ]);
    // Pieces counted short at the airport move nothing.
    expect(result.events!.filter((event) => event.provider_code === 'discrepancy').map((event) => [event.location, event.stage])).toEqual([['BAH', undefined], ['BAH', undefined]]);
    const { events } = dateLocalClocks('gulf-air-cargo', result);
    expect(events!.at(-1)).toMatchObject({ time: '2026-11-04T14:40:00+05:30', time_zone_basis: 'place' });
    expect(events!.find((event) => event.location === 'BAH')).toMatchObject({ time: '2026-11-05T10:46:00+03:00' });
  });

  it('delivers a waybill once every piece is', () => {
    const start = ['3 pieces at 30.5 kilos **departed** on flight GF135 on 04NOV from Delhi, India to Bahrain, Bahrain', '04NOV'] as const;
    const one = ['1 piece at 10.0 kilos **delivered** to consignee at 1015 hrs on 06NOV at Bahrain, Bahrain', '06NOV 10:15'] as const;
    expect(read([one, start])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', weight_kg: 30.5, last_update_local: '2026-11-06T10:15:00' });
    expect(read([['2 pieces at 20.5 kilos **delivered** to consignee at 1130 hrs on 06NOV at Bahrain, Bahrain', '06NOV 11:30'], one, start]))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-11-06T11:30:00' });
  });

  it('gives a day its latest year, a week ahead at most', () => {
    const days = (readAt: string, ...rows: string[]) => read(rows.map((day) => [`1 piece at 1.0 kilos **manifested** on flight GF1 on ${day} from Delhi, India to Bahrain, Bahrain`, day]), Date.parse(readAt))
      .events!.map((event) => event.local_time);
    expect(days('2027-01-03T00:00:00Z', '05JAN', '30DEC')).toEqual(['2027-01-05', '2026-12-30']);
    expect(days('2026-12-28T00:00:00Z', '02JAN', '28DEC')).toEqual(['2027-01-02', '2026-12-28']);
    expect(days('2026-12-01T00:00:00Z', '29FEB')).toEqual(['2024-02-29']);
  });

  it('keeps an unknown waybill, a booked one and an unreadable page apart', () => {
    expect(() => parseGulfAir(none(WAYBILL), WAYBILL)).toThrow(NotFoundError);
    expect(() => parseGulfAir(none('072-12345675'), WAYBILL)).toThrow(IndeterminateError);
    expect(() => read([['50 pieces at 1400.0 kilos **booking confirmed** on flight GF135 on 04NOV from Delhi, India to Bahrain, Bahrain', '04NOV']])).toThrow(NoHistoryError);
    expect(() => parseGulfAir('<form><div class="g-recaptcha"></div></form>', WAYBILL)).toThrow(ChallengeError);
    for (const body of ['', 'nope', '<table class="summary"></table>', history([['**departed** on flight GF135', '04NOV']]),
      history([['50 pieces at 1400.0 kilos departed on flight GF135', '04NOV']]), history([['50 pieces at 1400.0 kilos **departed** on flight GF135', '31FEB']])]) {
      expect(() => parseGulfAir(body, WAYBILL), body.slice(-90)).toThrow(SchemaError);
    }
  });

  it('asks the page for the whole waybill, and turns away another airline’s', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(page));
    for (const raw of [WAYBILL, WAYBILL.replace('-', ''), WAYBILL.slice(4)]) await expect(tracker(fetcher).track({ number: raw })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(new Set(fetcher.mock.calls.map(([url]) => url))).toEqual(new Set([gulfPageUrl(WAYBILL)]));
    fetcher.mockClear();
    for (const raw of ['157-12345675', '072-12345676', '0721234567', '']) await expect(tracker(fetcher).track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(gulfWaybill('072 1234 5675')).toBe('072-12345675');
  });

  it('recognizes a waybill the page holds, and reads a refusal as one', async () => {
    await expect(tracker(async () => new Response(page)).recognize!(WAYBILL.replace('-', ''))).resolves.toMatchObject({ known: true });
    await expect(tracker(async () => new Response(none('072-12345675'))).recognize!('07212345675')).resolves.toMatchObject({ known: false });
    await expect(tracker(async () => new Response('denied', { status: 403 })).track({ number: WAYBILL })).rejects.toBeInstanceOf(ChallengeError);
    expect(detectCarrierMatch('07212345675')).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['gulf-air-cargo']) });
  });

  it('maps every status it stages', () => {
    for (const entry of statuses.entries.filter(({ stage }) => stage)) {
      expect(statusMapAnswer({ carrier: 'gulf-air-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});
