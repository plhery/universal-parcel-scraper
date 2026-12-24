import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { capabilityUrlFromTyped, normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SEVEN_HOURS_LOOKUP } from './adapter.js';
import { normalizeSevenHoursNumber, parseSevenHours, SEVEN_HOURS_APPLICATION_ID, sevenHoursOrderId } from './parser.js';
import { statusMap } from './status.js';

// The public sample from numbers.json, an order id as its link writes it, and the synthetic fixture's id.
const SAMPLE = 'WsZUmERW8q';
const OTHER = 'Zz9Zz9Zz9Z';
const link = (order: string, query = '') => `https://api.7hoursexpress.com/tracking/?objectId=${order}${query}`;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const LISTED = fixture('listed');
const NOT_FOUND = fixture('not-found');
const ROWS = fixture('rows');
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = (fetcher: typeof fetch, order = OTHER) => carrier(fetcher).track({ number: order.toUpperCase(), trackingUrl: link(order) }, { budgetMs: 2000 });
/** A synthetic reply for the id with these rows. */
const reply = (status: unknown, objectId: unknown = OTHER) => ({ result: { objectId, status } });
const row = (date: unknown, time: unknown, text: unknown = 'Synthetic step') => ({ date, time, text });

describe('7 Hours Express tracking links', () => {
  it('reads the order id as the link writes it, bound to the tracking number', () => {
    expect(sevenHoursOrderId(link(SAMPLE), SAMPLE.toUpperCase())).toBe(SAMPLE);
    expect(sevenHoursOrderId(link(SAMPLE, '&language=en&utm_source=sms'), SAMPLE)).toBe(SAMPLE);
    expect(sevenHoursOrderId(`https://api.7hoursexpress.com/tracking?language=cn&objectId=${SAMPLE}`, SAMPLE)).toBe(SAMPLE);
    expect(normalizeCarrierInputs('7hours-express', SAMPLE.toUpperCase(), link(SAMPLE, '&language=en'), ''))
      .toEqual({ trackingUrl: link(SAMPLE), postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('7hours-express', SAMPLE.toUpperCase(), '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    expect(parseTrackingInput(link(SAMPLE, '&language=en')))
      .toMatchObject({ trackingNumber: SAMPLE, carrier: '7hours-express', trackingUrl: link(SAMPLE, '&language=en') });
    for (const other of [link(OTHER), `http://api.7hoursexpress.com/tracking/?objectId=${SAMPLE}`, `https://7hoursexpress.com/tracking/?objectId=${SAMPLE}`,
      `https://api.7hoursexpress.com/?objectId=${SAMPLE}`, `${link(SAMPLE)}#top`, `${link(SAMPLE)}&x=1`, `${link(SAMPLE)}&language=fr`,
      `${link(SAMPLE)}&objectId=${SAMPLE}`, 'https://api.7hoursexpress.com/tracking/?objectId=WsZUm-RW8q', 'https://api.7hoursexpress.com/tracking/',
      `https://api.7hoursexpress.com/tracking/?objectid=${SAMPLE}`, 'not a link']) {
      expect(() => sevenHoursOrderId(other, SAMPLE), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads an order id of letters alone from its link, which vouches for it', () => {
    const letters = 'QvRmTzLpKw';
    expect(parseTrackingInput(link(letters))).toEqual({ trackingNumber: letters, carrier: '7hours-express', confidence: 'high',
      candidates: ['7hours-express'], preferred: [], trackingUrl: link(letters), source: 'link' });
    expect(parseTrackingInput(`Your order: ${link(letters, '&language=en')}`)).toMatchObject({ trackingNumber: letters, carrier: '7hours-express' });
    // Typed bare, letters alone stay no number, and a link's id must still fit its shape.
    expect(parseTrackingInput(letters)).toMatchObject({ trackingNumber: '', confidence: 'none' });
    for (const other of [link('QvRmT'), link('A'.repeat(41)), link('QvRm-TzLpKw')]) expect(parseTrackingInput(other), other).toMatchObject({ trackingNumber: '' });
  });

  it("builds the link from the id as the reader typed it, keeping the case its tracker needs", () => {
    expect(capabilityUrlFromTyped('7hours-express', ` ${SAMPLE} `)).toBe(link(SAMPLE));
    expect(capabilityUrlFromTyped('7hours-express', 'QvRmTzLpKw')).toBe(link('QvRmTzLpKw'));
    // The link it builds is the one the carrier's input takes for the stored number.
    expect(normalizeCarrierInputs('7hours-express', SAMPLE.toUpperCase(), capabilityUrlFromTyped('7hours-express', SAMPLE)!, ''))
      .toMatchObject({ trackingUrl: link(SAMPLE) });
    for (const other of ['', 'ABCDE', 'A'.repeat(33), 'WsZUm-RW8q', 'WsZUm ERW8q', `${SAMPLE}&x=1`]) {
      expect(capabilityUrlFromTyped('7hours-express', other), other).toBeNull();
    }
    expect(capabilityUrlFromTyped('trusk', 'Ab12-Cd34_Ef')).toBe('https://track.trusk.com/Ab12-Cd34_Ef');
    // A carrier whose link the id alone cannot make, or none at all.
    for (const carrier of ['instabox', 'dhl', 'no-such-carrier']) expect(capabilityUrlFromTyped(carrier, SAMPLE), carrier).toBeNull();
  });

  it('takes order ids of 6 to 32 letters and digits', () => {
    expect(normalizeSevenHoursNumber(` ${SAMPLE} `)).toBe(SAMPLE.toUpperCase());
    for (const other of ['', 'ABCDE', 'A'.repeat(33), 'ABC_DEFGHI', 'ABCDEF;GHIJ']) {
      expect(() => normalizeSevenHoursNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('7 Hours Express tracking adapter', () => {
  it('asks the tracking page’s cloud function for the id its link writes, in English', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(ROWS));
    await expect(track(fetcher)).resolves.toMatchObject({ last_status_text: 'Synthetic delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(String(url)).toBe(SEVEN_HOURS_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init.body))).toEqual({ objectId: OTHER, language: 'en' });
    expect(new Headers(init.headers).get('x-parse-application-id')).toBe(SEVEN_HOURS_APPLICATION_ID);
    expect(carrier(fetcher)).toMatchObject({ id: '7hours-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('asks for the tracking link, which alone keeps the id’s letter case, and dates the rows on Pacific time', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(ROWS));
    expect(() => carrier(fetcher).track({ number: OTHER.toUpperCase() })).toThrow(expect.objectContaining({ kind: 'input_required', field: 'trackingUrl' }));
    expect(fetcher).not.toHaveBeenCalled();
    // A pasted link gives the tracking number and keeps itself for the lookup.
    const pasted = parseTrackingInput(link(OTHER, '&language=en'));
    const answer = await createTracker({ fetcher, env: {}, providers: [] }).track({ number: pasted.trackingNumber, carrier: '7hours-express', trackingUrl: pasted.trackingUrl });
    expect(answer).toMatchObject({ carrier: '7hours-express', source: '7hours-express' });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ objectId: OTHER, language: 'en' });
    // No place or destination names a clock, so the carrier's own, where it delivers, dates each row.
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-11-20T16:05', time_zone: 'America/Los_Angeles', time_zone_basis: 'carrier' });
    expect(Date.parse(answer.result.events[0]!.time!)).toBe(Date.parse('2026-11-21T00:05:00Z'));
  });

  it('reads the cloud function’s refusal of an unknown id, in any letter case, as not found', async () => {
    await expect(track(vi.fn<typeof fetch>().mockResolvedValue(json(NOT_FOUND, { status: 400 })))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads an order without rows as listed without history', async () => {
    await expect(track(vi.fn<typeof fetch>().mockResolvedValue(json(LISTED)), SAMPLE))
      .rejects.toMatchObject({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' });
  });

  it('keeps refusals, challenges, rate limits, moved routes and changed replies apart from a missing order', async () => {
    const answer = async (response: () => Response) => track(vi.fn<typeof fetch>().mockImplementation(async () => response())).catch((error: unknown) => error);
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(await answer(() => json('{"error":"unauthorized"}', { status: 403 }))).toMatchObject({ kind: 'challenge', reason: 'api_denied' });
    expect(await answer(() => html(challenge, { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html(challenge))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('', { status: 503 }))).toMatchObject({ kind: 'maintenance' });
    expect(await answer(() => json('{"code":155,"error":"Too many requests"}', { status: 400, headers: { 'Retry-After': '30' } })))
      .toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    expect(await answer(() => json('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => json('{"code":141,"error":"Invalid function: \\"queryOrderV2\\""}', { status: 400 }))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => json('{"code":141,"error":"无效运单号"}', { status: 400 }))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => json('{"code":141,"error":"Invalid Tracking Number","x":1}', { status: 400 }))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => json('{"code":1,"error":"Internal server error."}', { status: 400 }))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => html('Bad request', { status: 400 }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html('<h1>404</h1>', { status: 404 }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json(NOT_FOUND, { status: 404 }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html('', { status: 307, headers: { Location: 'https://api.7hoursexpress.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json(NOT_FOUND, { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('<!DOCTYPE html><html><body><div id="app"></div></body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json('not json'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json(NOT_FOUND))).toMatchObject({ kind: 'schema' });
  });
});

describe('7 Hours Express replies', () => {
  it('reads the rows newest first by their wall clocks, rows of one clock in the reverse of the reply’s order', () => {
    expect(parseSevenHours(JSON.parse(ROWS), OTHER)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Synthetic delivered', last_update: null, last_update_local: '2026-11-20T16:05', expected_delivery: null,
      events: [
        { local_time: '2026-11-20T16:05', location: 'Example City - Door', description: 'Synthetic delivered' },
        { local_time: '2026-11-20T13:40', description: 'Synthetic loaded on vehicle (Gate code 0000)' },
        { local_time: '2026-11-20T13:40', description: 'Synthetic pickup by driver (Synthetic note left beside the garage)' },
        { local_time: '2026-11-20T09:15', location: 'Sample Town', description: 'Synthetic order created' },
      ],
    });
  });

  it('reads a note that names a place, with where a delivery was left, as the row’s place, any other note after the wording, and no photo or coordinate', () => {
    const answer = JSON.stringify(parseSevenHours(JSON.parse(ROWS), OTHER));
    for (const hidden of ['example.invalid', 'proof', '1.25', '2.25', '1.5', '2.5', 'Latitude']) expect(answer).not.toContain(hidden);
    const event = (note: unknown) => parseSevenHours(reply([{ ...row('2026-11-20', '14:05'), note }]), OTHER).events![0]!;
    expect(event('Left the parcel behind the side gate').description).toBe(`${event('').description} (Left the parcel behind the side gate)`);
    const place = (note: unknown) => parseSevenHours(reply([{ ...row('2026-11-20', '14:05'), note }]), OTHER).events?.[0]?.location;
    for (const named of ['Sample Town', 'Sample Town - Door', 'Sample Town - Front Desk', 'Saint-Example', 'Coeur d’Example', 'Señora Example Hub', 'Example City - Left With Neighbor']) {
      expect(place(named), named).toBe(named);
    }
    expect(place('  Sample   Town -  Door ')).toBe('Sample Town - Door');
    for (const other of ['12 Example Street', 'Gate 0000', 'Sample Town - Door - Back', 'Left the parcel behind the side gate', 'Sample Town -Door',
      'Sample Town - ', `${'Example '.repeat(7)}Town`, 'A'.repeat(61), 'Sample, Town', '', ' ', 42, null, ['Sample Town']]) {
      expect(place(other), String(other)).toBeUndefined();
    }
  });

  it('gives where a delivery was left as its note, and no other row\'s', () => {
    const at = (text: string, note: unknown) => parseSevenHours(reply([{ ...row('2026-11-20', '14:05'), text, note }]), OTHER);
    const left = at('Delivered', 'Sample Town - Front Desk');
    expect(left).toMatchObject({ status: 'delivered', delivery_note: 'Front Desk' });
    expect(left.events![0]).toMatchObject({ location: 'Sample Town - Front Desk', description: 'Delivered' });
    expect(viewerText(left)).not.toContain('Front Desk');
    for (const other of [at('Delivered', 'Sample Town'), at('Delivered', ''), at('Out for Delivery', 'Sample Town - Door')]) expect(other).not.toHaveProperty('delivery_note');
  });

  it('reads a date and time only in the forms it knows', () => {
    const clock = (date: string, time: string) => parseSevenHours(reply([row(date, time)]), OTHER).events?.[0]?.local_time;
    expect(clock('2026-11-20', '14:05')).toBe('2026-11-20T14:05');
    expect(clock('2026/11/20', '14:05:09')).toBe('2026-11-20T14:05:09');
    expect(clock('11/20/2026', '2:05 PM')).toBe('2026-11-20T14:05');
    expect(clock('1/5/2026', '9:05')).toBe('2026-01-05T09:05');
    expect(clock('2026-1-5', '12:30 am')).toBe('2026-01-05T00:30');
    expect(clock('2026-01-05', '12:30:15 p.m.')).toBe('2026-01-05T12:30:15');
    for (const [date, time] of [['20/11/2026', '14:05'], ['2026-02-30', '14:05'], ['2026-11-20T14:05', '14:05'], ['Nov 20, 2026', '14:05'],
      ['2026.11.20', '14:05'], ['2026-11/20', '14:05'], ['20261120', '14:05'], ['2026-11-20', '24:00'], ['2026-11-20', '14:60'],
      ['2026-11-20', '13:05 PM'], ['2026-11-20', '00:30 AM'], ['2026-11-20', '14h05'], ['2026-11-20', '1405'], ['2026-11-20', ''], ['', '14:05']]) {
      expect(() => parseSevenHours(reply([row(date, time)]), OTHER), `${date} ${time}`).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads an order without rows as listed, and another order’s reply as inconclusive', () => {
    expect(() => parseSevenHours(JSON.parse(LISTED), SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    // The service matches the id case-sensitively, so an echo in another case is another order.
    expect(() => parseSevenHours(JSON.parse(LISTED), SAMPLE.toUpperCase())).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSevenHours(reply([row('2026-11-20', '14:05')], SAMPLE), OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The page reads the reply without the echo too.
    expect(parseSevenHours({ result: { status: [row('2026-11-20', '14:05')] } }, OTHER)).toMatchObject({ last_update_local: '2026-11-20T14:05' });
  });

  it('refuses a changed reply', () => {
    for (const changed of [null, [], 'x', {}, { result: null }, reply({}), reply(null), reply([null]), reply(['x']), reply([row(20261120, '14:05')]),
      reply([row('2026-11-20', null)]), reply([row('2026-11-20', '14:05', null)]), reply([row('2026-11-20', '14:05', ' ')]),
      reply([row('2026-11-20', '14:05', 7)]), reply([row('2026-11-20', '14:05')], 7),
      reply(Array.from({ length: 201 }, () => row('2026-11-20', '14:05')))]) {
      expect(() => parseSevenHours(changed, OTHER), JSON.stringify(changed)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('7 Hours Express statuses', () => {
  it('stages only the wordings statuses.json records, by their whole wording', () => {
    expect(statusMap.wholeWording).toBe(true);
    expect(statusMap.stage(null, 'synthetic delivered')).toBeUndefined();
    expect(statusMapAnswer({ carrier: '7hours-express', providerCode: null, description: 'Synthetic delivered' })).toEqual({ kind: 'unknown' });
  });
});
