import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { ENVIOPACK_AR, enviopackRefusal, parseEnviopackReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const shipment = JSON.parse(found)[0];
const withShipment = (fields: Record<string, unknown>) => JSON.stringify([{ ...shipment, ...fields }]);
const withScans = (tracking: unknown[], fields: Record<string, unknown> = {}) => withShipment({ tracking, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The day after the fixture's scans, in Buenos Aires.
const NOW = Date.parse('2026-03-14T15:00:00Z');
const parse = (body: string, number = 'TEST0000000001', now = NOW) => parseEnviopackReply(body, number, ENVIOPACK_AR, now);

describe('Envíopack Argentina', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by Envíopack\'s wordings and the shared rules', () => {
    const result = parse(found, ' test 0000000001 ');
    expect(result.events!.map(({ local_time, description, stage, stage_source }) => [local_time, description, stage, stage_source])).toEqual([
      ['2026-03-13T10:32:00', 'El envío ha sido entregado exitosamente', 'delivered', 'carrier_map'],
      ['2026-03-12T14:22:00', 'En sucursal de destino', undefined, undefined],
      ['2026-03-11T08:05:00', 'El envío fue retirado por el correo', 'accepted', 'carrier_map'],
      ['2026-03-10T17:40:00', 'El envío está listo para ser despachado', 'registered', 'carrier_map'],
      ['2026-03-10T09:12:00', 'El envío está en el depósito del vendedor', 'registered', 'carrier_map'],
    ]);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'El envío ha sido entregado exitosamente', last_update: null, last_update_local: '2026-03-13T10:32:00',
      expected_delivery: null, destination_country: 'AR' }));
    // The number is not one of Andreani's, so the courier is not named; the courier's phone and the estimate are not read.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result.receiver_address).toBe('Ciudad Ejemplo, Buenos Aires');
    expect(viewerText(result)).not.toMatch(/Ejemplo/);
    expect(JSON.stringify(result)).not.toMatch(/0800|16\/03/);
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('gives each scan the latest year that keeps it before the lookup, across a new year and a leap day', () => {
    const scans = [{ fecha: '29 de febrero 10:00', mensaje: 'Ingresado' }, { fecha: '28 de Diciembre 09:00', mensaje: 'En camino' },
      { fecha: 'lunes 3 de ene. 18:05', mensaje: 'En reparto' }];
    expect(parse(withScans(scans), 'TEST0000000001', Date.parse('2027-01-04T12:00:00Z')).events!.map((event) => event.local_time))
      .toEqual(['2027-01-03T18:05:00', '2026-12-28T09:00:00', '2024-02-29T10:00:00']);
    // A scan dated after the day after the lookup belongs to the year before; a year the wording gives is kept.
    expect(parse(withScans([{ fecha: '20 de marzo 08:00', mensaje: 'En camino' }])).events![0]!.local_time).toBe('2025-03-20T08:00:00');
    expect(parse(withScans([{ fecha: '20 de marzo de 2026 08:00', mensaje: 'En camino' }])).events![0]!.local_time).toBe('2026-03-20T08:00:00');
  });

  it('names the courier only when the catalog knows it in Argentina and the number is one of its own', () => {
    const andreani = '360000000000001';
    expect(parse(withShipment({ tracking_number: andreani }), andreani)).toMatchObject({ delivery_carrier: 'andreani' });
    const oca = '1234500000000000001';
    const atOca = withShipment({ tracking_number: oca, correo: { id: 'oca', nombre: 'OCA', telefono: null } });
    expect(parse(atOca, oca)).toMatchObject({ delivery_carrier: 'oca' });
    expect(parse(withShipment({ tracking_number: oca }), oca)).not.toHaveProperty('delivery_carrier');
    for (const correo of [null, { id: 'enviopack', nombre: 'Andreani' }, { id: 'x', nombre: 'Unknown courier' }]) {
      expect(parse(withShipment({ tracking_number: andreani, correo }), andreani), JSON.stringify(correo)).not.toHaveProperty('delivery_carrier');
    }
    const waiting = withScans([], { tracking_number: andreani });
    expect(() => parse(waiting, andreani)).toThrow(expect.objectContaining({ name: 'NoHistoryError', deliveryCarrier: 'andreani' }));
  });

  it('names who received the parcel, and cuts the name, identity document, phone numbers and e-mail addresses from the scans', () => {
    const result = parse(withScans([
      { fecha: '12 de marzo 10:00', mensaje: 'Visita fallida, comunicarse al tel. 011 0000-0000 o a ejemplo@example.com' },
      { fecha: '13 de marzo 10:32', mensaje: 'Entregado. Recibió: PERSONA EJEMPLO DNI 00000000' },
    ]));
    expect(result.events!.map((event) => event.description)).toEqual(['Entregado.', 'Visita fallida, comunicarse']);
    expect(result).toMatchObject({ status: 'delivered', current_stage_source: 'wording:language', signed_by: 'PERSONA EJEMPLO' });
    expect(JSON.stringify(result)).not.toMatch(/00000000|0000-0000|@/);
    expect(viewerText(result)).not.toMatch(/PERSONA/);
    const signer = (mensaje: string) => parse(withScans([{ fecha: '13 de marzo 10:32', mensaje }])).signed_by;
    expect(signer('Entregado, firmado por Persona Ejemplo, documento 00000000')).toBe('Persona Ejemplo');
    expect(signer('Entregado. Recibió: DNI 00000000')).toBeUndefined();
    expect(signer('Visita fallida. Recibió: Persona Ejemplo')).toBeUndefined();
  });

  it('reads the not-found reply as not found, a shipment without scans as no history, and another or several shipments as inconclusive', () => {
    expect(enviopackRefusal(404, missing, ENVIOPACK_AR)).toMatchObject({ kind: 'not_found' });
    expect(() => parse('[]')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(withScans([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parse(withScans([{ fecha: '13 de marzo 10:32', mensaje: ' ' }]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parse(found, 'TEST0000000009')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(JSON.stringify([shipment, shipment]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parse(withShipment({ tracking_number: undefined }))).toMatchObject({ status: 'delivered' });
    expect(enviopackRefusal(400, JSON.stringify({ code: 400, message: 'No se pudo obtener el tracking' }), ENVIOPACK_AR)).toMatchObject({ kind: 'indeterminate' });
    const route = JSON.stringify({ code: 404, message: 'No route found for "GET https://api.enviopack.com/trackingx/TEST0000000001"' });
    for (const [status, body] of [[404, route], [404, '<html></html>'], [301, ''], [403, '']] as const) {
      expect(enviopackRefusal(status, body, ENVIOPACK_AR), `${status} ${body}`).toMatchObject({ kind: 'transport' });
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify([null]), withScans({} as unknown as unknown[]), withScans(['x']),
      withShipment({ correo: 'Andreani' }), withScans([{ fecha: '2026-03-13 10:32', mensaje: 'En camino' }]),
      withScans([{ fecha: '13 de marzzo 10:32', mensaje: 'En camino' }]), withScans([{ fecha: '30 de febrero de 2026 10:32', mensaje: 'En camino' }]),
      withScans([{ fecha: '13 de marzo 25:32', mensaje: 'En camino' }]), withScans([{ mensaje: 'En camino' }])]) {
      expect(() => parse(body), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the API for the number in its address as the tracking page does, and treats other HTTP answers as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'epzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EPZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://api.enviopack.com/tracking/EPZZ00000001');
    expect(init).toMatchObject({ headers: { Origin: 'https://tracking.enviopack.com.ar', Referer: 'https://tracking.enviopack.com.ar/' } });
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABCDEFGH', 'EP1', 'X'.repeat(41) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html></html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
