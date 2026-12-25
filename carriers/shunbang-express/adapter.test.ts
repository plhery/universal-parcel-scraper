import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeShunBangNumber, parseShunBangPage, SHUNBANG_PAGE, shunBangCode, shunBangLookup, ShunBangTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The public number the found page answers, and the invented one the not-found page answers.
const NUMBER = 'SBEAA8000845072YQ';
const UNKNOWN = 'SBEAA1234567890YQ';
const OTHER = 'SBEAA1000000001YQ';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const item = (rows: string[][], copy = '', number = NUMBER) => `<div class="tracklist-item"><p class="text-uppercase" title="${number}">${number}</p>`
  + `<div class="yqcr-details-english"><div class="yqcr-details"><dl class="des-block"><dt><span>Destination</span></dt>`
  + `${rows.map(([time, text]) => `<dd><i></i><div class="text"><time>${time}</time><p>${text}</p></div></dd>`).join('')}</dl></div></div>`
  + `<textarea class="contents">${copy}</textarea></div>`;
const page = (...items: string[]) => `<html><body><div id="all">${items.join('')}</div></body></html>`;

describe('ShunBang Express pages', () => {
  it('reads the item’s English rows newest first on their wall clocks to the second, delivered on its status code', () => {
    const result = parseShunBangPage(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-05-30T19:53:27', 'The shipment has been successfully delivered', 'delivered'],
      ['2026-05-30T14:33:40', 'The shipment has been loaded onto the delivery vehicle.', 'out_for_delivery'],
      ['2026-05-29T03:12:08', 'The shipment has been processed in the parcel center of origin', 'in_transit'],
      ['2026-05-26T15:32:00', 'Custom clearance completed', 'in_transit'],
      ['2026-05-25T20:46:00', 'Parcel arrives at Airport, Parcel Arrival', 'in_transit'],
      ['2026-05-25T00:05:00', 'Parcel is leaving Airport, Parcel Leaving Port', 'in_transit'],
      ['2026-05-24T20:07:00', 'The shipment is in transit to DHL.', 'in_transit'],
      ['2026-05-24T19:00:00', 'Parcel departure in Transit Facility, Parcel Departure Linehaul Agent', 'in_transit'],
      ['2026-05-24T15:59:00', 'Customs declaration completed', 'in_transit'],
      ['2026-05-23T13:15:30', 'Parcel dispatched from Sorting Centre', 'in_transit'],
      ['2026-05-22T22:57:17', 'Parcel processed at Sorting Centre', 'in_transit'],
      ['2026-05-22T22:07:14', 'Parcel received at Sorting Centre', 'in_transit'],
      ['2026-05-21T17:55:42', 'Parcel Data Received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', destination_country: 'DE',
      last_status_text: 'The shipment has been successfully delivered', last_update: null, last_update_local: '2026-05-30T19:53:27', expected_delivery: null });
    expect(result.events!.some((event) => 'time' in event || 'location' in event)).toBe(false);
    // The number More info shows as TrackingNo, never the order number beside it.
    const lastMile = /more_info_trackNo" type="hidden" value="(\d+)"/.exec(found)![1]!;
    expect(result.delivery_tracking_number).toBe(lastMile);
    for (const none of ['', '0', 'null', NUMBER]) {
      expect(parseShunBangPage(found.replaceAll(`value="${lastMile}"`, `value="${none}"`), NUMBER)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('stages an item without a known code by its rows, on the minute when the copy text lists other rows', () => {
    const rows = [['2026-03-05 08:00', 'Out for delivery'], ['2026-03-04 22:10', 'Departed from origin airport'],
      ['2026-03-04 22:10', 'Departed from origin airport']];
    const result = parseShunBangPage(page(item(rows, `num：${NUMBER}\nparcel_status：NO\ndest：\nOrigin：CN2026-03-05 08:00:41 Out for delivery\n`)), NUMBER);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-05T08:00:00', 'Out for delivery'], ['2026-03-04T22:10:00', 'Departed from origin airport']]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads its notice for the number as not found, other notices and other numbers as inconclusive', () => {
    expect(() => parseShunBangPage(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const twice = item([['2026-03-05 08:00', 'Out for delivery']]);
    for (const [body, number] of [[missing.replaceAll(`title="${UNKNOWN}"`, `title="${OTHER}"`), UNKNOWN],
      [missing.replaceAll("We can't find any information", 'Query failed'), UNKNOWN], [found, OTHER], [page(), NUMBER], [page(twice, twice), NUMBER]]) {
      expect(() => parseShunBangPage(body!, number!), number).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an item without rows as without history, block pages as challenges and other pages as schema errors', () => {
    expect(() => parseShunBangPage(page(item([])), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseShunBangPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page(item([['soon', 'Out for delivery']])), page(item([['2026-02-31 08:00', 'Out for delivery']])),
      page(item([['2026-03-05 08:00', '']])), page(item([['', 'Out for delivery']]))]) {
      expect(() => parseShunBangPage(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeShunBangNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['SB12', 'SHUNBANGEXPRESS', `${NUMBER},${UNKNOWN}`, '1'.repeat(41)]) {
      expect(() => normalizeShunBangNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and suggests it for its own numbers, which recognition asks it about', () => {
    for (const name of ['ShunBang Express', 'ShunBang', 'KJY', '顺邦科技物流']) expect(carrierIdFromName(name), name).toBe('shunbang-express');
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ confidence: 'low', candidates: ['shunbang-express'] });
    expect(recognitionAskedCarriers(NUMBER)).toContain('shunbang-express');
  });
});

describe('ShunBang Express tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const asked = new URL(String(url));
      expect([asked.origin + asked.pathname, asked.searchParams.get('shipment'), new Headers(init?.headers).get('referer')])
        .toEqual(['http://tracking.kjy.com/track_kjy', number, SHUNBANG_PAGE]);
      expect(asked.searchParams.get('xfc')).toMatch(/^[A-Za-z0-9]{3}$/);
      return reply();
    });
    return { fetcher, tracker: new ShunBangTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('makes the page’s code from the number’s first character', () => {
    expect(shunBangCode(NUMBER, () => 0)).toBe('PeP');
    expect(shunBangCode('N1000', () => 0.999)).toBe('NhN');
    expect(shunBangCode('Z1000', () => 0)).toBe('PZP');
    expect(shunBangLookup(NUMBER, 'PeP')).toBe(`http://tracking.kjy.com/track_kjy?xfc=PeP&shipment=${NUMBER}`);
  });

  it('opens the page the form opens and reads its answers', async () => {
    await expect(tracker(NUMBER, html(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(UNKNOWN, html(missing)).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(UNKNOWN, html(missing));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(NUMBER, html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(NUMBER, html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(NUMBER, html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(NUMBER, html('', 302)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
