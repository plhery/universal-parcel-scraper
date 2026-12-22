import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseEpakaPage, parseEpakaReply } from './parser.js';
import { epakaStage } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const abroad = fixture('page-abroad.html');
const domestic = fixture('page-domestic.html');
const unknown = fixture('page-unknown.html');
const ORDER = '99990002';
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = '1000123456789U';
const caught = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('epaka.pl tracking page', () => {
  it('reads an order by its own number, with the depots and the courier that follows it under its waybill', () => {
    const result = parseEpakaPage(domestic, ' 9999 0002 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-12-09T10:53:00', 'przesyłka doręczona do odbiorcy', 'Gdańsk', 'delivered'],
      ['2026-12-08T05:35:00', 'przesyłka w sortowni DHL', 'Gdańsk', 'in_transit'],
      ['2026-12-07T21:10:00', 'przesyłka w sortowni DHL', 'Warszawa', 'in_transit'],
      ['2026-12-07T14:49:00', 'przesyłka w sortowni DHL', 'Łuków', 'in_transit'],
      ['2026-12-07T13:15:00', 'przesyłka odebrana od nadawcy', 'Łuków', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_update: null,
      last_update_local: '2026-12-09T10:53:00', expected_delivery: null, delivery_carrier: 'dhl-ecommerce-pl', delivery_tracking_number: '30000000002' });
  });

  it('names a depot once where the page writes it twice, and leaves out a scan without one', () => {
    const result = parseEpakaPage(abroad, '99990001');
    expect(result.events!.map((event) => event.location)).toEqual([...Array(4).fill('VARNA'), ...Array(5).fill('VIENNA'), ...Array(3).fill('RASZYN'),
      'ŁUKÓW', 'ŁUKÓW', undefined]);
    expect(result).toMatchObject({ status: 'delivered', delivery_carrier: 'fedex', delivery_tracking_number: '380000000001' });
    const twoWords = parseEpakaPage(abroad.replaceAll('VARNA VARNA', 'STARA ZAGORA STARA ZAGORA').replaceAll('VIENNA VIENNA', 'BIELSKO BIAŁA'), '99990001');
    expect(new Set(twoWords.events!.map((event) => event.location))).toEqual(new Set(['STARA ZAGORA', 'BIELSKO BIAŁA', 'RASZYN', 'ŁUKÓW', undefined]));
  });

  it('gives no second number when the waybill itself was asked, and no courier for a key it does not follow', () => {
    const waybill = parseEpakaPage(domestic.replace('value="99990002"', 'value="30000000002"'), '30000000002');
    expect(waybill).toMatchObject({ delivery_carrier: 'dhl-ecommerce-pl' });
    expect(waybill).not.toHaveProperty('delivery_tracking_number');
    const own = parseEpakaPage(domestic.replace('/sledzenie-przesylek/dhl', '/sledzenie-przesylek/swiat-przesylek'), ORDER);
    expect(own).not.toHaveProperty('delivery_carrier');
    expect(own).not.toHaveProperty('delivery_tracking_number');
  });

  it('tells an unknown number, an order without a scan, another number and a page it cannot read apart', () => {
    expect(caught(() => parseEpakaPage(unknown, '99999999'))).toMatchObject({ kind: 'not_found' });
    const booked = domestic.replace(/(<div class="tracking-page-result[\s\S]*?<tbody>)[\s\S]*?(<\/table>)/, '$1</tbody>$2');
    expect(caught(() => parseEpakaPage(booked, ORDER))).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'dhl-ecommerce-pl',
      deliveryTrackingNumber: '30000000002' });
    expect(caught(() => parseEpakaPage(domestic, '99990003'))).toMatchObject({ kind: 'indeterminate' });
    expect(caught(() => parseEpakaPage('<html><title>Just a moment...</title></html>', ORDER))).toMatchObject({ kind: 'challenge' });
    const checked = unknown.replace('99999999', ORDER)
      .replace(/Nie udało się odnaleźć przesyłki[^<]*/, 'Musisz potwierdzić, że nie jesteś robotem');
    expect(caught(() => parseEpakaPage(checked, ORDER))).toMatchObject({ kind: 'challenge' });
    for (const page of ['<html></html>', domestic.replace('id="trackingContainer"', ''), domestic.replace('>2026-12-09<', '>09.12.2026<'),
      domestic.replace('>2026-12-09<', '>2026-02-30<')]) {
      expect(caught(() => parseEpakaPage(page, ORDER))).toMatchObject({ kind: 'schema' });
    }
  });

  it("reads the Polish couriers' own words, and leaves a word none of them has without a stage", () => {
    expect(['Przesyłka przekazana kurierowi do doręczenia', 'Przesyłka doręczona', 'Kurier odebrał przesyłkę od nadawcy.', 'Przyjęta w Oddziale Ambro Express',
      'Przesyłka dotarła do Polski', 'Odbiorca odmówił przyjęcia przesyłki', 'Delivered'].map((wording) => epakaStage(wording)?.stage)).toEqual([
      'out_for_delivery', 'delivered', 'accepted', 'in_transit', 'in_transit', 'exception', 'delivered']);
    expect(epakaStage('Przesyłka zważona')).toBeNull();
  });

  it('asks the page first, and the API for a waybill when the page does not answer', async () => {
    const pages = vi.fn<typeof fetch>().mockImplementation(async () => new Response(domestic, { status: 200 }));
    await expect(adapter(environment(pages)).track({ number: ORDER })).resolves.toMatchObject({ status: 'delivered' });
    expect(pages.mock.calls.map(([url]) => String(url))).toEqual([`${PAGE}/${ORDER}`]);

    const blocked = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(PAGE)
      ? new Response('<title>Just a moment...</title>', { status: 403 }) : new Response(found, { status: 200 })));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).resolves.toMatchObject({ delivery_carrier: 'dpd-pl' });
    expect(blocked.mock.calls.map(([url]) => String(url))).toEqual([`${PAGE}/${NUMBER}`, `${LOOKUP}?labelNumber=${NUMBER}`]);
    blocked.mockClear();
    // The API does not look up order numbers.
    await expect(adapter(environment(blocked)).track({ number: ORDER })).rejects.toMatchObject({ kind: 'challenge' });
    expect(blocked).toHaveBeenCalledTimes(1);

    const absent = vi.fn<typeof fetch>().mockImplementation(async () => new Response(unknown.replace('99999999', NUMBER), { status: 200 }));
    await expect(adapter(environment(absent)).recognize!(NUMBER)).resolves.toEqual({ known: false });
    expect(absent).toHaveBeenCalledTimes(1);
  });
});

describe('epaka.pl API', () => {
  it('reads the scans newest first, once each, and names the courier that follows the waybill', () => {
    const result = parseEpakaReply(found, ' 1000123456789u ');
    expect(result.events!.map(({ local_time, description, provider_code }) => [local_time, description, provider_code])).toEqual([
      ['2026-03-03T14:25:00', 'Przesyłka doręczona', '190101'],
      ['2026-03-03T08:02:00', 'Wydanie przesyłki do doręczenia', '170304'],
      ['2026-03-02T22:40:00', 'Przyjęcie przesyłki w oddziale', '040101'],
      ['2026-03-02T10:14:00', 'Przesyłka odebrana przez kuriera', '030103'],
    ]);
    expect(result).toMatchObject({ last_status_text: 'Przesyłka doręczona', last_update: null, last_update_local: '2026-03-03T14:25:00', expected_delivery: null,
      delivery_carrier: 'dpd-pl' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(JSON.stringify(result)).not.toMatch(/logo|svg/);
  });

  it('stages the wording the shared rules know, and reads a time in UTC as an instant', () => {
    const result = parseEpakaReply(withReply({
      traces: [{ date: '2026-03-03 14:25:00', code: 'D', status: 'Delivered' }, { date: '2026-03-03 08:02', code: 'OT', status: 'Out for delivery' }],
      courier: { id: 3, name: 'UPS' },
    }), '1Z999AA10123456784');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_update: null, last_update_local: '2026-03-03T14:25:00', delivery_carrier: 'ups' });
    expect(result.events!.map((event) => [event.local_time, event.stage])).toEqual([['2026-03-03T14:25:00', 'delivered'],
      ['2026-03-03T08:02:00', 'out_for_delivery']]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(parseEpakaReply(withReply({ traces: [{ date: '2026-03-03T13:25:00Z', code: 'D', status: 'Delivered' }] }), NUMBER))
      .toMatchObject({ last_update: '2026-03-03T13:25:00.000Z' });
  });

  it("maps epaka's courier ids, reads a new one by its name, and names no courier for epaka's own services", () => {
    const courier = (value: unknown) => parseEpakaReply(withReply({ courier: value }), NUMBER).delivery_carrier;
    expect(courier({ id: 2, name: 'Geis' })).toBe('geis-pl');
    expect(courier({ id: 50, name: 'GLS Krajowy' })).toBe('gls-pl');
    expect(courier({ id: '18', name: 'Pocztex 24' })).toBe('poczta-polska');
    expect(courier({ id: 999, name: 'InPost' })).toBe('inpost');
    expect(courier({ id: 999, name: 'DHL' })).toBeUndefined();
    expect(courier({ id: 25, name: 'epaka.pl economy' })).toBeUndefined();
    expect(courier({ id: 63, name: 'DPD' })).toBeUndefined();
    expect(courier(null)).toBeUndefined();
  });

  it('reads the 404 message as inconclusive and scans without wording as no history', () => {
    expect(() => parseEpakaReply(missing, 'EPZZ0000000001', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(caught(() => parseEpakaReply(withReply({ traces: [] }), NUMBER))).toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'dpd-pl' });
    expect(caught(() => parseEpakaReply(JSON.stringify({ traces: [{ date: '2026-03-03T13:25:00Z', code: 'X', status: ' ' }] }), NUMBER)))
      .toMatchObject({ name: 'NoHistoryError' });
    const refused = JSON.stringify({ errors: [{ field: 'labelNumber', message: 'Nie podano numeru listu przowozowego.' }], status: 400 });
    expect(() => parseEpakaReply(refused, NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parseEpakaReply(JSON.stringify({ errors: [], status: 400 }), NUMBER, 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEpakaReply('<pre>Cannot GET /v1/tracking</pre>', NUMBER, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseEpakaReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    const trace = reply.traces[0];
    for (const body of ['<html></html>', '[]', withReply({ traces: {} }), withReply({ traces: ['x'] }), withReply({ courier: 'DPD' }),
      withReply({ traces: [{ ...trace, date: '02.03.2026 09:14' }] }), withReply({ traces: [{ ...trace, date: '2026-02-30T09:14:00Z' }] })]) {
      expect(() => parseEpakaReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the waybill alone with a JSON content type, and treats another HTTP answer as an unavailable API', async () => {
    const api = (body: string, status: number) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(PAGE)
      ? new Response('', { status: 503 }) : new Response(body, { status })));
    const fetcher = api(missing, 404);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'epzz 0000 0000 01' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const [url, init] = fetcher.mock.calls.at(-1)!;
    expect(String(url)).toBe(`${LOOKUP}?labelNumber=EPZZ0000000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init!.headers).get('content-type')).toBe('application/json');
    await expect(adapter(environment(api(found, 200))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['1000;123456', 'ABCDEFGH', '12345']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(adapter(environment(api('', 429))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(api('<title>Just a moment...</title>', 403))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(api('{"status":415}', 415))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
