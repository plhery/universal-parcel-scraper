import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { isOxpertaNotFound, normalizeOxpertaNumber, parseOxpertaReply } from './parser.js';
import { oxpertaStage, oxpertaStateLabel, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = '3230000000000017';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withScans = (...tracking: Record<string, unknown>[]) => withReply({ tracking });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status }));

describe('Oxperta Express', () => {
  it('reads the scans newest first at their wall clocks, once each, with the state the widget heads the page with', () => {
    const result = parseOxpertaReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-11T12:47:00', 'Entregado', 'ENTREGADO', 'delivered'],
      ['2026-03-11T08:02:00', 'En reparto', 'EN_REPARTO', 'out_for_delivery'],
      ['2026-03-11T06:18:30', 'Clasificado en plataforma', 'CLASIFICADO', 'in_transit'],
      ['2026-03-10T21:05:00', 'Envío en tránsito', 'EN_TRANSITO', 'in_transit'],
      ['2026-03-10T17:42:00', 'Envío recogido', 'RECOGIDO', 'accepted'],
      // A scan with a date alone stays a day, and one without wording takes its state's label.
      ['2026-03-09', 'Pendiente de recogida', 'PENDIENTE_RECOGIDA', 'registered'],
    ]);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado', last_update: null, last_update_local: '2026-03-11T12:47:00', expected_delivery: null,
      receiver_address: 'SABADELL' }));
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // Oxperta delivers it itself.
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('reads a clock that states a zone as an instant, and refuses one it cannot read', () => {
    const at = (fecha: unknown) => parseOxpertaReply(withScans({ codigo: 'EN_TRANSITO', fecha }), NUMBER).events![0]!;
    expect(at('2026-03-10T21:05:00.000Z')).toEqual(expect.objectContaining({ time: '2026-03-10T21:05:00.000Z' }));
    expect(at('2026-03-10T22:05:00+0100')).toEqual(expect.objectContaining({ time: '2026-03-10T21:05:00.000Z' }));
    expect(at('2026-03-10 21:05')).toEqual(expect.objectContaining({ local_time: '2026-03-10T21:05:00' }));
    expect(parseOxpertaReply(withScans({ codigo: 'EN_TRANSITO', fecha: '2026-03-10T21:05:00Z' }), NUMBER))
      .toMatchObject({ last_update: '2026-03-10T21:05:00.000Z' });
    for (const fecha of ['2026-02-30', '10/03/2026 21:05', '2026-03-10T24:00', '2026-03-10T21:60', '2026-03-10T21', '', null]) {
      expect(() => at(fecha), String(fecha)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('heads with an incident, as the state or the newest scan, over the scans’ stages', () => {
    const incident = parseOxpertaReply(withReply({ estado: 'EN_REPARTO', tracking: [...reply.tracking.slice(0, 6),
      { codigo: 'AUSENTE', fecha: '2026-03-11T13:10:00', descripcion: 'Destinatario ausente', tipo: 'INCIDENCIA' }] }), NUMBER);
    expect(incident).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Con incidencia' });
    expect(incident.events![0]).toMatchObject({ provider_code: 'AUSENTE', stage: 'exception', stage_source: 'carrier_map' });
    expect(parseOxpertaReply(withReply({ estado: 'INCIDENCIA' }), NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: 'Con incidencia' });
    // An alert is shown with a warning but does not change the state.
    expect(parseOxpertaReply(withReply({ estado: 'EN_REPARTO', tracking: [...reply.tracking.slice(0, 6),
      { codigo: 'EN_REPARTO', fecha: '2026-03-11T13:10:00', descripcion: 'Entrega concertada', tipo: 'ALERTA' }] }), NUMBER))
      .toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'En reparto' });
  });

  it('reads a pickup point drop as ready for pickup, and a state it does not know by the scans', () => {
    expect(parseOxpertaReply(withReply({ estado: 'ENTREGADO_EN_PUNTO' }), NUMBER))
      .toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'entregado en punto' });
    const unknown = parseOxpertaReply(withReply({ estado: 'DEVUELTO' }), NUMBER);
    expect(unknown).toMatchObject({ current_stage: 'delivered', last_status_text: 'devuelto' });
    const unread = parseOxpertaReply(withReply({ estado: '', tracking: [{ codigo: 'XYZ', fecha: '2026-03-11', descripcion: 'Xyzzy' }] }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'Xyzzy', last_update_local: '2026-03-11' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(unread.events![0]).not.toHaveProperty('stage');
  });

  it('names the carrier that delivers only when the number is one of that carrier’s', () => {
    expect(parseOxpertaReply(withReply({ courier: 'CORREOS EXPRESS' }), NUMBER)).toMatchObject({ delivery_carrier: 'correos-express' });
    for (const courier of ['GLS', 'SEUR', 'Oxperta Express', 'Mensajero 7', '', null]) {
      expect(parseOxpertaReply(withReply({ courier }), NUMBER), String(courier)).not.toHaveProperty('delivery_carrier');
    }
    expect(() => parseOxpertaReply(withReply({ courier: 'Correos Express', tracking: [] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'correos-express' }));
  });

  it('reads only the tracker’s not-found error as not found, a shipment without scans as no history, and another one as inconclusive', () => {
    expect(isOxpertaNotFound(missing)).toBe(true);
    for (const body of ['Cannot GET /api/tracking/', '{"error":"Envío no encontrado.","codigo":1}', '{"error":"Localizador inválido."}', '', 'null']) {
      expect(isOxpertaNotFound(body), body).toBe(false);
    }
    expect(() => parseOxpertaReply(withReply({ tracking: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseOxpertaReply(withReply({ tracking: null }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseOxpertaReply(found, '3230000000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOxpertaReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The widget falls back on the number asked when the record does not state it.
    expect(parseOxpertaReply(withReply({ localizador: undefined }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseOxpertaReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', 'null', withReply({ tracking: {} }), withReply({ tracking: ['x'] })]) {
      expect(() => parseOxpertaReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the widget’s lookup, and keeps other answers apart from a missing shipment', async () => {
    const fetcher = answering(missing, 404);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'oxzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('OXZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}OXZZ00000001`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'application/json' } });
    await expect(adapter(environment(answering(found))).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(adapter(environment(answering(found))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const refusals: [string, number, string][] = [
      ['<!DOCTYPE html><pre>Cannot GET /api/tracking/</pre>', 404, 'transport'],
      ['{"error":"Localizador inválido. Debe tener entre 8 y 30 caracteres alfanuméricos."}', 400, 'transport'],
      ['{"error":"Too many requests"}', 429, 'rate_limited'],
      ['', 410, 'transport'],
      ['', 302, 'transport'],
      ['', 403, 'challenge'],
    ];
    for (const [body, status, kind] of refusals) {
      await expect(adapter(environment(answering(body, status))).track({ number: NUMBER }), `${status}`).rejects.toMatchObject({ kind });
    }
    const quiet = vi.fn<typeof fetch>();
    for (const number of ['', '1234567', 'OXZZ-0000001', `X${'0'.repeat(30)}`]) {
      await expect(adapter(environment(quiet)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(quiet).not.toHaveBeenCalled();
    expect(normalizeOxpertaNumber('3230 0000 0000 0017')).toBe(NUMBER);
  });
});

describe('Oxperta Express status vocabulary', () => {
  it('records the widget’s states with their labels and the stages the map gives them', () => {
    expect(statuses.entries).toHaveLength(12);
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(oxpertaStage(entry.code, entry.wording), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(oxpertaStateLabel(entry.code), entry.code).toBe(entry.wording);
    }
    expect(oxpertaStateLabel('DEVUELTO_ORIGEN')).toBe('devuelto origen');
    expect(statusMap.stage(null, 'entregado')).toBeUndefined();
  });
});
