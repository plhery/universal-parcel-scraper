import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { STATUS_MAPS } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, correosEcuadorEndpoint, CorreosEcuadorTracker } from './adapter.js';
import { correosEcuadorReply, normalizeCorreosEcuadorNumber, parseCorreosEcuador } from './parser.js';
import { correosEcuadorStage, correosEcuadorStatusStage, withoutReceiver } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample: a USPS parcel that cleared customs in Quito and was delivered.
const ITEM = 'CH166241282US';
// A synthetic code with a valid check digit, which the tracker does not know.
const UNKNOWN = 'RR900000005EC';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(text(name)) as { success: boolean; data: Record<string, unknown> & { eventos: Record<string, unknown>[] } };
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: Response) => vi.fn<typeof fetch>().mockResolvedValueOnce(body);
// One scan, as the tracker writes it.
const scan = (fecha: unknown, hora: unknown, gestion: unknown, oficina: unknown = 'Ag. Synthetic', pais: unknown = 'ECUADOR', estaEnAduana = false) =>
  ({ secuencia: 1, gestion, fecha, hora, oficina, pais, observacion: null, estaEnAduana });
// The sample's answer with these scans and fields in place of its own.
const withScans = (eventos: unknown[], fields: Record<string, unknown> = {}) => {
  const found = fixture('found');
  return { ...found, data: { ...found.data, totalEventos: eventos.length, ...fields, eventos } };
};
// The map the catalog registers for the carrier, asked as the app asks it.
const registered = (wording: string) => STATUS_MAPS['correos-ecuador']!.stage(null, normalizeStatusWording(wording));
const BLOCKED = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
const MOVED = '<!DOCTYPE html><html><head><title>Servicios Postales del Ecuador</title></head><body>La página que intentas visitar no está disponible</body></html>';

describe('Servicios Postales del Ecuador tracking adapter', () => {
  it('asks the tracking page\'s public route for the whole code through the supplied transport', async () => {
    const fetcher = answering(reply(text('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CorreosEcuadorTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ch 166 241 282 us ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(url).toBe(`https://sipostal.serviciopostal.gob.ec/api-core/api/v1/public/shipments/${ITEM}/tracking?page=1`);
    expect(correosEcuadorEndpoint(ITEM)).toBe(url);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init.body).toBeUndefined();
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'correos-ecuador', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the sample\'s newest scans as wall clocks, with who took the parcel, and says the history goes on', () => {
    const result = parseCorreosEcuador(fixture('found'), ITEM);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado al cliente', last_update: null, last_update_local: '2022-09-01T16:19:00', expected_delivery: null,
      destination_country: 'EC', history_truncated: true, signed_by: 'NOMBRE APELLIDO' });
    expect(viewerText(result)).not.toMatch(/NOMBRE|APELLIDO/);
    expect(result.events).toEqual([
      { local_time: '2022-09-01T16:19:00', location: 'Ag. CCNU, ECUADOR', description: 'Entregado al cliente', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2022-08-31T10:00:00', location: 'Ag. CCNU, ECUADOR', description: 'Recibido en oficina de Distribución', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2022-08-26T17:03:00', location: 'Centro Clasificación Quito, ECUADOR', description: 'Despachado a oficina Ag. CCNU', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2022-08-26T14:08:00', location: 'Centro Clasificación Quito, ECUADOR', description: 'Recibido en oficina', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2022-08-22T10:48:00', location: 'Centro Clasificación Quito, ECUADOR', description: 'Despachado a oficina', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(JSON.stringify(result.events)).not.toMatch(/NOMBRE|APELLIDO/);
    expect(JSON.stringify(result)).not.toMatch(/0000000000|Recibido por/);
    // The whole history, as the item's account sees it, is not cut short.
    expect(parseCorreosEcuador(withScans(fixture('found').data.eventos, { accesoCompleto: true }), ITEM)).not.toHaveProperty('history_truncated');
  });

  it('reads the day as the page does, to the minute, and the place without ISO\'s article', () => {
    const times = (fecha: unknown, hora: unknown) => parseCorreosEcuador(withScans([scan(fecha, hora, 'Recibido en oficina')]), ITEM).events![0]!.local_time;
    expect(times('2024-05-02T23:59:41', '23:59:41')).toBe('2024-05-02T23:59:00');
    expect(times('2024-05-02T00:00:00', '9:05')).toBe('2024-05-02T09:05:00');
    // Without a clock of its own, the day's is read.
    expect(times('2024-05-02T08:07:06', null)).toBe('2024-05-02T08:07:00');
    expect(times('2024-05-02 08:07', '-')).toBe('2024-05-02T08:07:00');
    // Between slashes the day comes first, unless the second number cannot be a month.
    expect(times('03/09/2024', '10:00')).toBe('2024-09-03T10:00:00');
    expect(times('09/13/2024', '10:00')).toBe('2024-09-13T10:00:00');
    expect(times('03/09/2024 10:00:00', '')).toBe('2024-09-03T10:00:00');
    for (const [fecha, hora] of [['2022-08-32T10:00:00', '10:00'], ['2022-02-29', '10:00'], ['2022-08-01', '24:00'], ['2022-08-01T10:00:00', '10:60'],
      ['2022-08-01', null], ['13/13/2022', '10:00'], ['Ago. 1, 2022', '10:00'], ['2022-08-01T10:00:00', '10h00'], [20220801, '10:00']]) {
      expect(() => parseCorreosEcuador(withScans([scan(fecha, hora, 'Recibido en oficina')]), ITEM), String(fecha))
        .toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const abroad = parseCorreosEcuador(withScans([
      scan('2022-07-15T07:30:00', '07:30:00', 'Paquete enviado a país destino', 'United States of America (the)', 'UNITED STATES OF AMERICA (THE)'),
      scan('2022-07-11T16:17:00', '16:17:00', 'Envío recibido del cliente', null, 'United States of America (the)'),
      scan('2022-07-10T16:17:00', '16:17:00', 'Envío recibido del cliente', '  ', null),
    ]), ITEM);
    expect(abroad.events!.map((event) => event.location)).toEqual(['United States of America', 'United States of America', undefined]);
    expect(abroad).not.toHaveProperty('destination_country');
  });

  it('names who took an item only once it is delivered, without a number', () => {
    const signer = (...wordings: string[]) => parseCorreosEcuador(withScans(wordings.map((wording, index) =>
      scan(`2024-05-0${9 - index}T10:00:00`, '10:00:00', wording))), ITEM).signed_by;
    expect(signer('Entregado al cliente  - Recibido por: NOMBRE APELLIDO 0000000000', 'Recibido en oficina')).toBe('NOMBRE APELLIDO');
    expect(signer('Entregado al cliente - recibida por NOMBRE APELLIDO, 000000000-0')).toBe('NOMBRE APELLIDO');
    for (const taker of ['', '0000000000', '-', 'N/A 0000000000']) expect(signer(`Entregado al cliente - Recibido por: ${taker}`), taker).toBeUndefined();
    expect(signer('Recibido en oficina - Recibido por: NOMBRE APELLIDO')).toBeUndefined();
    expect(signer('Recibido en oficina', 'Entregado al cliente - Recibido por: NOMBRE APELLIDO')).toBeUndefined();
  });

  it('drops a receiver and any identity number from a wording', () => {
    expect(withoutReceiver('Entregado al cliente  - Recibido por: NOMBRE APELLIDO 0000000000')).toBe('Entregado al cliente');
    expect(withoutReceiver('Entregado al cliente  - recibida por NOMBRE')).toBe('Entregado al cliente');
    expect(withoutReceiver('Notificado 0999999999 al cliente')).toBe('Notificado al cliente');
    expect(withoutReceiver('Recibido en oficina')).toBe('Recibido en oficina');
  });

  it('keeps wording it cannot stage visible, and the stage of the scans before it, unless the tracker says the item is in customs', () => {
    const result = parseCorreosEcuador(withScans([
      scan('2022-09-03T10:00:00', '10:00:00', 'Estado sintético'),
      scan('2022-09-02T09:00:00', '09:00:00', 'Recibido en oficina'),
    ]), ITEM);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Estado sintético' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('history_truncated');
    const held = parseCorreosEcuador(withScans([
      scan('2022-08-15T14:19:00', '14:19:00', 'Estado sintético', 'Oficina Internacional QUITO', 'ECUADOR', true),
      // The map's stage stands for a scan in customs.
      scan('2022-08-09T11:22:00', '11:22:00', 'Recibido Ecuador- inicio procesamiento', 'Oficina Internacional QUITO', 'ECUADOR', true),
    ]), ITEM);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', destination_country: 'EC' });
    expect(held.events!.map((event) => [event.stage, event.stage_source])).toEqual([['customs', 'carrier_map'], ['in_transit', 'carrier_map']]);
  });

  it('reads a code the tracker does not know as not found, and one it holds no scans for as no history', async () => {
    expect(() => parseCorreosEcuador(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(answering(reply(text('not-found')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseCorreosEcuador(withScans([]), ITEM)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('binds the answer to the whole code and refuses a changed reply', () => {
    // An answer for another code is no answer for this one.
    expect(() => parseCorreosEcuador(fixture('not-found'), 'RR900000019EC')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCorreosEcuador(withScans(fixture('found').data.eventos, { guia: 'CH166241296US' }), ITEM))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const notFound = fixture('not-found');
    expect(() => parseCorreosEcuador({ ...notFound, data: { ...notFound.data, eventos: fixture('found').data.eventos } }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const changed of [
      null, [], { success: true }, { ...fixture('found'), success: false }, { success: true, data: { ...fixture('found').data, eventos: null } },
      withScans(fixture('found').data.eventos, { guia: undefined }), withScans(fixture('found').data.eventos, { encontrado: 'true' }),
      withScans(fixture('found').data.eventos, { totalEventos: '13' }), withScans(fixture('found').data.eventos, { totalEventos: -1 }),
      withScans(['Recibido en oficina']), withScans([scan('2022-08-01T10:00:00', '10:00:00', ' ')]), withScans([scan('2022-08-01T10:00:00', '10:00:00', null)]),
      withScans(Array.from({ length: 301 }, () => scan('2022-08-01T10:00:00', '10:00:00', 'Recibido en oficina'))),
    ]) {
      expect(() => parseCorreosEcuador(changed, ITEM), JSON.stringify(changed)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps one copy of a scan listed twice', () => {
    const twice = scan('2022-09-02T09:00:00', '09:00:00', 'Recibido en oficina');
    expect(parseCorreosEcuador(withScans([twice, twice]), ITEM).events).toHaveLength(1);
  });

  it('keeps refusals, block pages, moved routes and rate limits apart from a missing item, and retries a network failure once', async () => {
    await expect(carrier(answering(reply(BLOCKED))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(answering(reply('Forbidden', 403))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(answering(reply(BLOCKED, 503))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(answering(reply('', 503))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(answering(reply('', 302, { Location: '/Error' }))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(answering(reply(MOVED, 404))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(answering(reply('', 429, { 'Retry-After': '30' }))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    // A page in place of the JSON is a changed route, never a missing item.
    await expect(carrier(answering(reply(MOVED))).track({ number: ITEM })).rejects.toMatchObject({ kind: 'schema' });
    expect(() => correosEcuadorReply(`\uFEFF${text('not-found')}`)).not.toThrow();
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('found')));
    await expect(carrier(fetcher).track({ number: ITEM })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('takes S10 codes with a valid check digit and refuses anything else before a request', async () => {
    expect(normalizeCorreosEcuadorNumber('ch166241282us')).toBe(ITEM);
    for (const bad of ['CH166241283US', 'CH16624128US', '166241282', 'X'.repeat(65)]) {
      expect(() => normalizeCorreosEcuadorNumber(bad)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: 'CH166241283US' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps every recorded wording to its stage, with or without its receiver or office', () => {
    for (const entry of statuses.entries) {
      expect(correosEcuadorStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(registered(entry.wording), entry.wording).toBe(entry.stage);
    }
    for (const [wording, stage] of [
      ['Entregado al cliente  - Recibido por: NOMBRE APELLIDO 0000000000', 'delivered'],
      ['Despachado a oficina Ag. Synthetic', 'in_transit'],
      ['Despachado a oficina ', 'in_transit'],
      ['Proceso de revisión aduana - importación - Documentos', 'customs'],
    ] as const) {
      expect(registered(wording), wording).toBe(stage);
    }
    expect(correosEcuadorStatusStage('Despachado a oficinas')).toBeUndefined();
  });
});
