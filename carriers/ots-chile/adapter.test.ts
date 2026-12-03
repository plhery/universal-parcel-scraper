import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENANT } from './adapter.js';
import { BEARTRACK_WIDGET, parseBeartrackPage } from './beartrack.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const NUMBER = '20260310001';
const UNKNOWN = '48172936';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const parse = (html: string, number = NUMBER) => parseBeartrackPage(html, number, TENANT.provider);

/** The widget's page with these server data rows, streamed in as many pushes as given. */
const page = (...pushes: string[]) => `<!DOCTYPE html><html><body>${pushes.map((rows) => `<script>self.__next_f.push(${JSON.stringify([1, rows])})</script>`).join('')}</body></html>`;
/** The rows of a page for the number whose shipment component gets these props, after its loading state. */
const rows = (props: Record<string, unknown>) => [
  `9:${JSON.stringify(['$', '$Lb', null, { loading: [['$', 'div', 'l', { children: ['$', '$Lf', null, { followingNumber: '', data: null, error: null }] }]] }])}`,
  `11:${JSON.stringify(['$', 'div', null, { className: 'flex-1 w-full', children: ['$', '$Lf', null, { theme: 'light', ...props }] }])}`,
].join('\n') + '\n';
const event = (status: unknown, title: string, timestamp: string) => ({ status, title, statusText: title, timestamp, note: null });
const shipment = (events: unknown, raw: unknown = { status: 2 }, extra: Record<string, unknown> = {}) => page(rows({
  followingNumber: NUMBER, error: null,
  data: { shipment: { currentStatus: 'in_transit', events, receiver: null, destination: null, ...extra }, meta: { country: 'Chile' }, raw },
}));
const WAREHOUSE = event(2, 'En bodega', '2026-03-10T15:02:19.377Z');

describe('OTS Chile', () => {
  it('reads the events newest first, once each, staged by their codes, and the shipment’s stage by its own code', () => {
    const result = parse(found, ' #2026 0310 001 ');
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-10T16:20:08.640Z', 'En ruta', '3', 'out_for_delivery'],
      ['2026-03-10T15:02:19.377Z', 'En bodega', '2', 'in_transit'],
      ['2026-03-10T14:10:45.902Z', 'Recolectado', '1', 'accepted'],
      ['2026-03-10T12:31:02.118Z', 'Etiqueta descargada', '100', 'registered'],
      ['2026-03-10T12:05:37.056Z', 'Pendiente', '0', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'En ruta', last_update: '2026-03-10T16:20:08.640Z', expected_delivery: null });
    expect(result.events!.every((scan) => !scan.local_time)).toBe(true);
    // The event's note is not read.
    expect(JSON.stringify(result)).not.toContain('reparto');
  });

  it('drops the receiver and the address, and reads the stage from the events without the shipment’s code', () => {
    const receiver = { name: 'Ana', lastName: 'Rojas', address: 'Calle Falsa 123', city: 'Ñuñoa', phone: '+56900000000' };
    const result = parse(shipment([WAREHOUSE, event(31, 'En ruta de devolución', '2026-03-12T10:00:00.000Z')], { status: 31 },
      { receiver, destination: { address: 'Calle Falsa 123', commune: 'Ñuñoa', state: 'RM' } }));
    expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'En ruta de devolución' });
    expect(JSON.stringify(result)).not.toMatch(/Ana|Rojas|Falsa|Ñuñoa|5690/);
    expect(parse(shipment([WAREHOUSE, event(4, 'Entregado', '2026-03-11T13:00:00Z')], null)))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    // A code the status table does not list is staged by its words; the shipment's own code still leads.
    expect(parse(shipment([WAREHOUSE, event(57, 'Entregado en conserjería', '2026-03-11T13:00:00-03:00')], {})).events![0])
      .toMatchObject({ time: '2026-03-11T13:00:00-03:00', provider_code: '57', stage: 'delivered', stage_source: 'wording:language' });
    expect(parse(shipment([event(57, 'Entregado en conserjería', '2026-03-11T13:00:00Z')], { status: 2 })))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Entregado en conserjería' });
  });

  it('reads props the server outlined into a row of their own, or streamed in pieces', () => {
    const expected = parse(found);
    const outlined = (rows({ followingNumber: NUMBER, error: null, data: '$20' })
      + `20:${JSON.stringify({ shipment: { events: '$21', currentStatus: 'in_transit' }, raw: { status: 3 } })}\n`
      + `21:${JSON.stringify([event(1, 'Recolectado', '2026-03-10T14:10:45.902Z'), event(3, 'En ruta', '$D2026-03-10T16:20:08.640Z')])}\n`);
    expect(parse(page(outlined.slice(0, 150), outlined.slice(150)))).toMatchObject({ current_stage: 'out_for_delivery',
      last_update: expected.last_update, events: [expected.events![0], expected.events![2]] });
  });

  it('reads the widget’s not-found answer as not found, its other answers by kind, and a page for another number as inconclusive', () => {
    expect(() => parse(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(missing, '48172937')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(found, '20260310002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const answer = (error: string) => () => parse(page(rows({ followingNumber: NUMBER, data: null, error })));
    expect(answer('rate_limited')).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(answer('unavailable')).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(answer('forbidden')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(shipment([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parse(shipment(undefined))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses pages it cannot read, and reads a block page as an unavailable tracker', () => {
    const loadingOnly = page(rows({ followingNumber: NUMBER, data: null, error: null }).replace(/^11:.*\n/m, ''));
    for (const body of ['<html></html>', loadingOnly, page(rows({ followingNumber: NUMBER, data: null, error: null })),
      '<script>self.__next_f.push([1,"11:{"followingNumber"])</script>', page(rows({ followingNumber: NUMBER, error: null, data: { raw: {} } })),
      shipment({ 0: WAREHOUSE }), shipment([event('dos', 'En bodega', '2026-03-10T15:02:19Z')]),
      shipment([event(2, 'En bodega', '2026-03-10T15:02:19')]), shipment([event(2, 'En bodega', '')]), shipment(['En bodega'])]) {
      expect(() => parse(body), body.slice(-160)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parse('<html><head><title>Just a moment...</title></head></html>')).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('asks the widget as OTS Chile’s tracking page embeds it, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ` #${UNKNOWN} ` })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${BEARTRACK_WIDGET}/${UNKNOWN}?from=www.otschile.cl`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', headers: expect.objectContaining({ Referer: 'https://www.otschile.cl/tracking' }) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['OTS12345', '123', '1234;5678', '1'.repeat(21)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 307, headers: { Location: '/forbidden' } }));
    await expect(adapter(environment(forbidden)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
