import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, EXPRESS_ONE_ME_PAGE, expressOneMeLookupUrl } from './adapter.js';
import { parseExpressOneMe, parseExpressOneMePage } from './parser.js';

const SHIPMENT = '49900100000001';
const FIRST_PARCEL = '4990010000000116';
const SECOND_PARCEL = '4990010000000126';
const UNKNOWN = '49900198765432';
const TOKEN = 'SyntheticCsrfToken0000-0000_0000';
const SESSION = 'JSESSIONID=0000000000000000000000000000ABCD';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PAGE = text('page.html');
const FOUND = text('found.html');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...init.headers } });
const page = (body = PAGE, cookies = [`${SESSION}; Path=/; Secure; HttpOnly`], status = 200) => new Response(body, { status,
  headers: [['Content-Type', 'text/html;charset=UTF-8'], ...cookies.map((cookie) => ['set-cookie', cookie] as [string, string])] });
/** A site that serves the tracking page, then `lookup` for the fragment. */
const site = (lookup: () => Response, opened: () => Response = () => page()) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url) === EXPRESS_ONE_ME_PAGE ? opened() : lookup()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Express One Montenegro', () => {
  it('opens the tracking page, then asks for the fragment with the centre, the eight digits, the session and its token', async () => {
    const fetcher = site(() => html(FOUND));
    await expect(carrier(fetcher).track({ number: ' 499 001 00000001 ' })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[pageUrl, pageInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(pageUrl).toBe(EXPRESS_ONE_ME_PAGE);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(url).toBe(expressOneMeLookupUrl('499001', '00000001'));
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ 'track-trace-page-shipment-center': '499001', 'track-trace-page-shipment-number': '00000001' });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Cookie: SESSION, 'X-CSRF-TOKEN': TOKEN, 'HX-Request': 'true', Referer: EXPRESS_ONE_ME_PAGE } });
  });

  it('keeps each scan’s depot and wall clock, newest first and once each, with the recipient’s town and nothing about the sender', () => {
    const result = parseExpressOneMe(FOUND, SHIPMENT);
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-05T11:42:00', 'EO Primjer Grad', 'Isporučeno', 'delivered'],
      ['2026-03-05T08:15:00', 'EO Primjer Grad', 'Utovareno za isporuku', 'out_for_delivery'],
      ['2026-03-04T19:30:00', 'EO Podgorica', 'Pošiljka unijeta u sistem', 'accepted'],
      ['2026-03-04T14:02:00', 'EO Podgorica', 'Preuzimanje u toku', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Isporučeno', last_update: null, last_update_local: '2026-03-05T11:42:00', receiver_address: '00000 PRIMJER GRAD' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/UZORAK|REF/);
    expect(viewerText(result)).not.toMatch(/PRIMJER GRAD|00000/);
  });

  it('reads the shipment’s weight in kilograms, and not for one of its parcels', () => {
    const weighed = (weight: string) => FOUND.replace('<dt class="col-5 col-md-3">Referenca 1</dt>',
      `<dt>Težina</dt><dd>${weight}</dd><dt class="col-5 col-md-3">Referenca 1</dt>`);
    expect(parseExpressOneMe(weighed('1,25 kg'), SHIPMENT)).toMatchObject({ weight_kg: 1.25 });
    for (const [reply, number] of [[FOUND, SHIPMENT], [weighed('1,25'), SHIPMENT], [weighed('0,00 kg'), SHIPMENT], [weighed('1,25 kg'), `${SHIPMENT}16`]] as const) {
      expect(parseExpressOneMe(reply, number)).not.toHaveProperty('weight_kg');
    }
  });

  it('reads a parcel’s own scans, and the shipment’s status decides only for the whole shipment', () => {
    const second = parseExpressOneMe(FOUND, SECOND_PARCEL);
    expect(second).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Utovareno za isporuku' });
    expect(second.events).toHaveLength(3);
    expect(parseExpressOneMe(FOUND, FIRST_PARCEL).events).toHaveLength(3);
    expect(() => parseExpressOneMe(FOUND, '4990010000000136')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseExpressOneMe(FOUND, '49900100000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the notice as not found, a status without scans as no history or a summary, and refuses replies it cannot read', () => {
    expect(() => parseExpressOneMe(text('not-found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const empty = FOUND.replace(/<p class="lead mt-3">.*<\/dl>/, '');
    expect(parseExpressOneMe(empty, SHIPMENT)).toMatchObject({ current_stage: 'delivered', summary_only: true, events: [] });
    expect(() => parseExpressOneMe(empty.replace('<span>Isporučeno</span>', '<span>U tranzitu</span>'), SHIPMENT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', FOUND.replace('Broj pošiljke', 'Broj'), FOUND.replace('05.03.2026 11:42', '31.02.2026 11:42'),
      FOUND.replace('05.03.2026 11:42', '05.03.2026 24:42'), FOUND.replace('Paket br. 499 001 00000001 26', 'Paket 499'),
      FOUND.replace('<span class="ms-2">Isporučeno</span>', '')]) {
      expect(() => parseExpressOneMe(body, SHIPMENT), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseExpressOneMe('<html><title>Just a moment...</title></html>', SHIPMENT)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads the page’s token and refuses a page that changed or no longer offers the centre', () => {
    expect(parseExpressOneMePage(PAGE, '499005')).toEqual({ header: 'X-CSRF-TOKEN', token: TOKEN });
    expect(() => parseExpressOneMePage(PAGE, '499002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseExpressOneMePage(PAGE.replace(/<meta id="_csrf" [^>]*>/, ''), '499001')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts only the centres the form offers, and reads a refused session, a challenge and a moved route apart from a missing shipment', async () => {
    const tracker = carrier(site(() => html(text('not-found.html'))));
    await expect(tracker.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(site(() => html(FOUND))).recognize!(SHIPMENT)).resolves.toMatchObject({ known: true });
    for (const number of ['49900200000001', '4990010000001', '688001000000011', '499001000000011']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const answer = (lookup: () => Response, opened?: () => Response) => carrier(site(lookup, opened)).track({ number: SHIPMENT }, { budgetMs: 2_000 });
    await expect(answer(() => html('<main id="error-content-403"></main>', { status: 403 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answer(() => html('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer(() => html('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer(() => html(FOUND), () => page(PAGE, []))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answer(() => html(FOUND), () => page('', [], 302))).rejects.toMatchObject({ kind: 'transport' });
  });
});
