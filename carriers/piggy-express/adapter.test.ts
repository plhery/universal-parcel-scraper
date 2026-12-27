import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { isPartialAnswer } from '../../core/result/partial.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { normalizePiggyNumber, parsePiggy, readPiggyToken } from './parser.js';
import { piggyPlace } from './place.js';
import { statusMap } from './status.js';

// Day 366 of a year that has none: no number of a parcel.
const NUMBER = 'PG2636699999999917';
const TOKEN = 'SampleGuestToken0000000000000000000000AB';
const DELIVERED = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const NOT_FOUND = '<div class="tracking-error">\n  No record found\n</div>';
const FORM = `<form><input type="text" name="tracking" id="tracking" value=""><input type="hidden" name="token" id="token" value="${TOKEN}"></form>`;
// A mocked response names no address of its own, and a cookie is kept for the address that set it.
const page = () => Object.defineProperty(new Response(FORM, { headers: { 'Content-Type': 'text/html', 'Set-Cookie': 'laravel_session=sample-session; path=/; httponly' } }),
  'url', { value: PAGE });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const kind = (name: string) => expect.objectContaining({ kind: name });

describe('Piggy Express HTTP adapter', () => {
  it("opens the page for its session and token, then sends the number alone as the page's form does", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(html(DELIVERED));
    await expect(carrier(fetcher).track({ number: ' pg26 3669 9999 9999 17 ' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[first], [second, init]] = fetcher.mock.calls as [[string], [string, RequestInit]];
    expect([String(first), String(second)]).toEqual([PAGE, LOOKUP]);
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ _token: TOKEN, tracking: NUMBER });
    const headers = new Headers(init.headers);
    expect(init.method).toBe('POST');
    expect(headers.get('cookie')).toBe('laravel_session=sample-session');
    expect(headers.get('user-agent')).toBe('SyntheticHost/1.0');
    expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
  });

  it('refuses a number the tracker cannot be asked for before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'PG12', 'PG/2636699999999917?x']) await expect(carrier(fetcher).track({ number })).rejects.toEqual(kind('invalid_input'));
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizePiggyNumber('pg26-3669-9999-9999-17')).toBe(NUMBER);
  });

  it('starts once more with a new session when the tracker is out of reach, and takes no refusal for a missing parcel', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(html(NOT_FOUND));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toEqual(kind('not_found'));
    expect(fetcher).toHaveBeenCalledTimes(4);
    for (const [status, name] of [[419, 'transport'], [404, 'transport'], [302, 'transport'], [429, 'rate_limited']] as const) {
      const refused = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(html('', { status }));
      await expect(carrier(refused).track({ number: NUMBER }), String(status)).rejects.toEqual(kind(name));
      expect(refused).toHaveBeenCalledTimes(2);
    }
  });

  it('dates each scan by the clock of its place', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(html(DELIVERED));
    const { result } = await createTracker({ providers: [], fetcher }).track({ number: NUMBER, carrier: 'piggy-express' });
    const arrived = result.events.find((event) => event.description === 'Arrived Regional Destination Facility')!;
    expect(arrived).toMatchObject({ local_time: '2026-05-08T10:30:00', time: '2026-05-08T10:30:00-04:00', time_zone: 'America/New_York' });
  });
});

describe('Piggy Express reply', () => {
  it('reads the scans newest first, each on its wall clock, with its place and stage', () => {
    const result = parsePiggy(DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-05-12T17:35:00', expected_delivery: null });
    expect(isPartialAnswer(result)).toBe(false);
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-05-12T17:35:00', 'Delivered', 'EXAMPLE CITY, DE, US', 'delivered'],
      ['2026-05-12T09:25:00', 'Parcel currently being arrived', 'EXAMPLE CITY, DE, US', 'in_transit'],
      ['2026-05-11T11:50:00', 'In Transit', 'EXAMPLE CITY, DE, US', 'in_transit'],
      ['2026-05-11T08:05:00', 'The courier has received this parcel', 'EXAMPLE CITY, DE, US', 'in_transit'],
      ['2026-05-09T07:40:00', 'Arriving at the destination city, about to distribute to the post office', 'EXAMPLE CITY', 'in_transit'],
      ['2026-05-08T19:15:00', 'Leaving transportation partner department', 'DE, US', 'in_transit'],
      ['2026-05-08T10:30:00', 'Arrived Regional Destination Facility', 'DE, US', 'in_transit'],
      ['2026-05-06T08:00:00', 'In Transit to Next Facility', 'TX, US', 'in_transit'],
      ['2026-05-05T06:20:00', 'Arrived Regional Origin Facility', 'TX, US', 'in_transit'],
      ['2026-05-04T18:45:00', 'Departed from Facility', 'Sampleville, TX, US', 'in_transit'],
      ['2026-05-04T09:10:00', 'Processing at Facility', 'Sampleville, TX, US', 'in_transit'],
    ]);
    // The postcode beside the town is the recipient's.
    expect(JSON.stringify(result)).not.toContain('00000');
  });

  it("leaves a wording it does not know to the shared rules, and a parcel on its way at its newest scan", () => {
    const moving = parsePiggy(DELIVERED.replace('>Delivered<', '>Out for Delivery<'));
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: expect.stringMatching(/^wording:/) });
    const unknown = parsePiggy(DELIVERED.replace('>Delivered<', '>Sample wording<'));
    expect(unknown.events![0]).not.toHaveProperty('stage');
    expect(unknown).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Sample wording' });
    expect(statusMap.stage(null, 'Sample wording')).toBeUndefined();
  });

  it("reads only the tracker's own words as an unknown number", () => {
    expect(() => parsePiggy(NOT_FOUND)).toThrow(kind('not_found'));
    for (const body of ['', '<div class="tracking-error">Sample failure</div>', '<div class="tracking-result"><ul class="sessions"></ul></div>']) {
      expect(() => parsePiggy(body), body).toThrow(kind('indeterminate'));
    }
    for (const body of ['<html><body>Another page</body></html>', DELIVERED.replace('2026-05-08 10:30:00', '2026-05-38 10:30:00'), DELIVERED.replace('>Delivered<', '><')]) {
      expect(() => parsePiggy(body)).toThrow(kind('schema'));
    }
    expect(() => readPiggyToken('<form></form>')).toThrow(kind('schema'));
  });

  it('says when the history is longer than it keeps', () => {
    const card = /<li>[\s\S]*?<\/li>/.exec(DELIVERED)![0];
    const long = parsePiggy(DELIVERED.replace('</ul>', `${card.repeat(100)}</ul>`));
    expect(long.events).toHaveLength(100);
    expect(isPartialAnswer(long)).toBe(true);
  });

  it('writes a place from the town up, with its country', () => {
    expect(['ON,SAMPLE CITY,A1A 1A1', 'CA', 'SAMPLE CITY', 'XX,SAMPLE CITY', ''].map(piggyPlace)).toEqual([
      'SAMPLE CITY, ON, Canada', 'CA, US', 'SAMPLE CITY', 'XX, SAMPLE CITY', '']);
  });
});

describe('Piggy Express numbers and links', () => {
  it('knows its numbers by PG, the year and the day of the year', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'piggy-express', confidence: 'high', candidates: ['piggy-express'] });
    // No such day; Passport's letters at the end; one digit short.
    for (const other of ['PG2636799999999917', 'PG2600099999999917', 'PG9999999917CA', 'PG263669999999991']) {
      expect(detectCarrierMatch(other).candidates, other).not.toContain('piggy-express');
    }
  });

  it('reads the number of its tracking links, without the postcode one can carry', () => {
    for (const url of [`https://piggyexp.com/track?tracking=${NUMBER}`, `https://piggyship.com/tracking/q/${NUMBER}`, `https://piggyship.com/tracking/q/${NUMBER}+00000`]) {
      expect(parseTrackingInput(url), url).toMatchObject({ trackingNumber: NUMBER, carrier: 'piggy-express', source: 'link' });
    }
  });
});
