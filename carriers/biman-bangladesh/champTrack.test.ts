import { describe, expect, it, vi } from 'vitest';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter as azal, AZAL } from '../azerbaijan-airlines-cargo/adapter.js';
import { adapter as icelandair, ICELANDAIR } from '../icelandair-cargo/adapter.js';
import { adapter as vietnam, VIETNAM_AIRLINES } from '../vietnam-airlines-cargo/adapter.js';
import delivered from '../vietnam-airlines-cargo/fixtures/delivered.json' with { type: 'json' };
import vietnamNumbers from '../vietnam-airlines-cargo/numbers.json' with { type: 'json' };
import { adapter as biman, BIMAN } from './adapter.js';
import { champLookupUrl, champPageUrl, parseChampTrack } from './champTrack.js';
import parts from './fixtures/champ-99767220602.json' with { type: 'json' };
import freightAero from './fixtures/awb-99767220602.json' with { type: 'json' };
import { FREIGHT_AERO_LOOKUP, freightAeroPageUrl, parseFreightAero } from './freightAero.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number, HANOI = vietnamNumbers.records[0]!.number;
type Reply = typeof delivered;
const edited = (edit: (row: Reply['trackingList'][number]) => void) => { const reply = structuredClone(delivered); edit(reply.trackingList[0]!); return JSON.stringify(reply); };
const unknown = (waybill: string) => ({ success: true, errorMessage: null, trackingList: [{ awb: waybill, segmentList: null,
  errorMessage: `Could not find AWB ${waybill}. Please check your request and try again.` }] });
const PAGE = '<title>Track &amp; Trace</title><script type="text/javascript" src="js/non-captcha.js"></script>';
const page = (html = PAGE) => {
  const headers = new Headers({ 'content-type': 'text/html' });
  headers.append('set-cookie', 'session-id=one; path=/; HttpOnly'); headers.append('set-cookie', 'route=two;path=/');
  return new Response(html, { headers });
};
const environment = (fetcher: typeof fetch, trawl: TrawlClient | null = null) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl, browserExecutablePath: null });
const site = (reply: unknown, html = PAGE) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).includes('_bridge.asp') ? Response.json(reply) : page(html)));

describe("CHAMP's Track & Trace", () => {
  it('reads a shipment from Delhi delivered in Hanoi, on each station clock', () => {
    const result = parseChampTrack(JSON.stringify(delivered), HANOI, VIETNAM_AIRLINES);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '27 pieces 686.0 Kg delivered',
      last_update: null, last_update_local: '2026-09-14T20:52:00', weight_kg: 686, destination_country: 'VN' });
    expect(result.events).toHaveLength(14);
    expect(result.events!.find((event) => event.provider_code === 'Received from flight')).toEqual({ local_time: '2026-09-14T03:06:00',
      description: '27 pieces 686.0 Kg physically received from VN986 13SEP26', location: 'Hanoi Noibai (HAN)',
      provider_code: 'Received from flight', stage: 'in_transit', stage_source: 'carrier_map' });
    // "with status – KK", Cargo-IMP's confirmed booking, is not part of the wording.
    expect(result.events!.at(-1)).toMatchObject({ description: '20 pieces 650.0 Kg booked on VN980 07SEP26', stage: 'registered' });
    const dated = dateLocalClocks('vietnam-airlines-cargo', result).events!;
    expect([dated[0]!.time, dated.at(-1)!.time]).toEqual(['2026-09-14T20:52:00+07:00', '2026-09-04T21:38:00+05:30']);
  });

  it("gives Biman's sample the events, stages and places of freight.aero's reply", () => {
    const events = (result: { events?: { local_time?: string; stage?: string; location?: string }[] }) => result.events!.map((event) => [event.local_time, event.stage]);
    const here = parseChampTrack(JSON.stringify(parts), NUMBER, BIMAN), there = parseFreightAero(JSON.stringify(freightAero), NUMBER, BIMAN);
    expect(events(here)).toEqual(events(there));
    expect(here).toMatchObject({ current_stage: 'delivered', weight_kg: 2396, destination_country: 'CA' });
  });

  it('dates an undated departure by its flight, and leaves out another event without a clock', () => {
    const blank = (status: string) => edited((row) => { for (const list of Object.values(row.segmentList)) for (const event of list) if (event.status === status) event.timestamp = ''; });
    expect(parseChampTrack(blank('Departed on flight'), HANOI, VIETNAM_AIRLINES).events!.find((event) => event.provider_code === 'Departed on flight')).toMatchObject({ local_time: '2026-09-13' });
    expect(parseChampTrack(blank('Manifested on flight'), HANOI, VIETNAM_AIRLINES).events!.map((event) => event.provider_code)).not.toContain('Manifested on flight');
  });

  it("moves an arrival dated with its flight's day, before the flight left, to the next day", () => {
    // Invented: Hanoi files the arrival after midnight under 13 September.
    const early = edited((row) => { for (const event of row.segmentList.HAN) if (event.status === 'Received from flight') event.timestamp = '13 Sep 2026 - 03:06'; });
    expect(parseChampTrack(early, HANOI, VIETNAM_AIRLINES).events!.find((event) => event.provider_code === 'Received from flight')).toMatchObject({ local_time: '2026-09-14T03:06:00' });
  });

  it('delivers a single piece, which the total writes "1 pc"', () => {
    const one = edited((row) => { row.pieces = '1 pc'; for (const event of row.segmentList.HAN) event.statusMsg = event.statusMsg.replace('27 pieces', '1 piece'); });
    expect(parseChampTrack(one, HANOI, VIETNAM_AIRLINES)).toMatchObject({ current_stage: 'delivered' });
  });

  it('keeps an unknown waybill, a lookup not run and an unreadable reply apart', () => {
    const parse = (body: string) => parseChampTrack(body, HANOI, VIETNAM_AIRLINES);
    expect(() => parse(JSON.stringify(unknown(HANOI)))).toThrow(NotFoundError);
    expect(() => parse(JSON.stringify(unknown('738-12345675')))).toThrow(IndeterminateError);
    expect(() => parse(JSON.stringify({ success: false, errorMessage: 'Response contains invalid characters.' }))).toThrow(IndeterminateError);
    expect(() => parse(edited((row) => { (row as { errorMessage: unknown }).errorMessage = 'Host is down'; }))).toThrow(IndeterminateError);
    expect(() => parse(edited((row) => { (row as { segmentList: unknown }).segmentList = {}; }))).toThrow(NoHistoryError);
    for (const body of ['nope', '[]', '{}', '{"success":true,"trackingList":[]}', edited((row) => { (row as { segmentList: unknown }).segmentList = 'none'; }),
      edited((row) => { row.segmentList.HAN[0]!.timestamp = '31 Feb 2026 - 10:00'; }), edited((row) => { row.segmentList.HAN[0]!.status = ''; })]) {
      expect(() => parse(body), body.slice(0, 60)).toThrow(SchemaError);
    }
  });

  it("opens the airline's page for its session, then asks for the one waybill", async () => {
    const fetcher = site(delivered);
    await expect(vietnam(environment(fetcher)).track({ number: HANOI.replace('-', '') })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://track.champ.aero/vn',
      `https://track.champ.aero/track_and_trace_bridge.asp?awb_number=${HANOI}&airline_id=vn&version=`]);
    expect(new Headers(fetcher.mock.calls[1]![1]!.headers).get('cookie')).toBe('session-id=one; route=two');
  });

  it.each([[vietnam, VIETNAM_AIRLINES], [azal, AZAL], [icelandair, ICELANDAIR], [biman, BIMAN]])('asks by its own code and prefix alone (%#)', async (adapter, airline) => {
    const waybill = `${airline.prefix}-12345675`;
    const fetcher = site(unknown(waybill)), tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '12345675' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([champPageUrl(airline), champLookupUrl(waybill, airline)]);
    await expect(tracker.recognize!(waybill)).resolves.toMatchObject({ known: false });
    fetcher.mockClear();
    for (const number of [`${airline.prefix}-12345676`, '020-12345675', '1234567']) await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a page that asks for a CAPTCHA, a refusal and a changed page as what they are', async () => {
    const track = (fetcher: typeof fetch) => vietnam(environment(fetcher)).track({ number: HANOI });
    await expect(track(site(delivered, PAGE.replace('non-captcha', 'captcha')))).rejects.toBeInstanceOf(ChallengeError);
    await expect(track(async () => new Response('', { status: 403 }))).rejects.toBeInstanceOf(ChallengeError);
    await expect(track(site(delivered, '<title>Moved</title>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(async () => new Response(PAGE))).rejects.toMatchObject({ kind: 'transport' });
  });

  it("sends Biman's lookup to the browser service only when its page asks for a CAPTCHA", async () => {
    const captured = { url: freightAeroPageUrl(NUMBER), html: '', statusCode: 200, tier: 3, cookies: [], timings: [{ tier: 3, reason: 'freight-aero-reply' }],
      capturedResponses: [{ url: FREIGHT_AERO_LOOKUP, status: 200, trackingNumberSubmitted: NUMBER.replace('-', ''), headers: {}, body: JSON.stringify(freightAero) }] };
    const asked = (html: string) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith('https://trawl.invalid') ? Response.json(captured)
        : String(url).includes('_bridge.asp') ? Response.json(unknown(NUMBER)) : page(html)));
      return { fetcher, tracker: biman(environment(fetcher, new TrawlClient('https://trawl.invalid'))) };
    };
    const closed = asked(PAGE.replace('non-captcha', 'captcha'));
    await expect(closed.tracker.track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(closed.fetcher).toHaveBeenCalledTimes(2);
    closed.fetcher.mockClear();
    // Recognition stays plain HTTP.
    await expect(closed.tracker.recognize!(NUMBER)).rejects.toBeInstanceOf(ChallengeError);
    expect(closed.fetcher).toHaveBeenCalledTimes(1);
    const open = asked(PAGE);
    await expect(open.tracker.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(open.fetcher).toHaveBeenCalledTimes(2);
  });
});
