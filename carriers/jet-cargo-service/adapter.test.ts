import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, JET_CARGO_SITE, jetCargoClock, jetCargoLookupUrl, normalizeJetCargoNumber, parseJetCargo } from './adapter.js';

// Made-up numbers: the synthetic order's, and one the service answers as unknown.
const NUMBER = 'JCS99000017';
const UNKNOWN = 'TEST0000000199';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = () => JSON.parse(text('found.json')) as { ordenes: Record<string, unknown>[]; motivos: unknown[] };
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jet Cargo Service', () => {
  it('takes the company’s names, claims no shape and reads the number out of its timeline links', () => {
    for (const name of ['Jet Cargo Service', 'Jet Cargo Service S.A.C.']) expect(carrierIdFromName(name), name).toBe('jet-cargo-service');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('jet-cargo-service');
    expect(parseTrackingInput(`https://www.jetcargoservice.com/timeline/${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'jet-cargo-service' });
  });

  it('asks the tracker’s service for the whole number, and reads its own words as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://appjcs.com/rest/index.php/ordenes/obtener_orden/${UNKNOWN}`);
    expect(String(url)).toBe(jetCargoLookupUrl(UNKNOWN));
    expect(init).toMatchObject({ redirect: 'manual', headers: { Referer: JET_CARGO_SITE } });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(text('not-found.json')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads an order’s timeline and failed deliveries newest first on Peru’s wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(text('found.json')));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER.toLowerCase() });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-09-12T14:05:00', 'AREQUIPA', 'Entregado al Consignatario', 'delivered'],
      ['2026-09-11T18:30:00', 'AREQUIPA', 'Motivo no entrega: CLIENTE AUSENTE', 'failed_attempt'],
      ['2026-09-11T07:15:00', 'AREQUIPA', 'Recepcionado en agencia destino', 'in_transit'],
      ['2026-09-09T21:40:00', 'LIMA', 'Despachado a destino', 'in_transit'],
      ['2026-09-08T16:20:00', 'LIMA', 'Registrado en Origen', 'accepted'],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'ENTREGADO',
      last_update_local: '2026-09-12T14:05:00', weight_kg: 4.5 });
    expect(result).toMatchObject({ sender_name: 'REMITENTE DE PRUEBA', receiver_name: 'CONSIGNATARIO DE PRUEBA',
      receiver_address: 'DIRECCION DE PRUEBA 123', signed_by: 'RECEPTOR DE PRUEBA' });
    for (const value of ['CONSIGNATARIO DE PRUEBA', 'DIRECCION DE PRUEBA', 'RECEPTOR DE PRUEBA']) expect(viewerText(result)).not.toContain(value);
    // The identity number stays behind.
    expect(JSON.stringify(result)).not.toContain('00000000');
    for (const event of result.events!) {
      expect(statusMapAnswer({ carrier: 'jet-cargo-service', description: event.description! })).toEqual({ kind: 'mapped', stage: event.stage });
    }
  });

  it('shows only the steps an order on its way has reached', () => {
    const payload = found();
    Object.assign(payload.ordenes[0]!, { estadooperacion: 'EN RUTA', swdd: '0', swe: '0', fdd: null, fecharecepcion: '0000-00-00 00:00:00',
      nombrecliente: '', consignatario: '', direccion: ' ' });
    payload.motivos = [];
    const result = parseJetCargo(payload, NUMBER);
    expect(result.events!.map((event) => event.description)).toEqual(['Despachado a destino', 'Registrado en Origen']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'EN RUTA', last_status_text: 'EN RUTA' });
    // Someone named before the delivery hasn't signed for it.
    for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'signed_by']) expect(result).not.toHaveProperty(field);
    expect(jetCargoClock('08/09/2026 16:20')).toBe('2026-09-08T16:20:00');
    expect(jetCargoClock('2026-09-08')).toBe('2026-09-08');
  });

  it('reads anything else as a failure, never as not found', async () => {
    const lookup = (body: BodyInit, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response(body, init))))
      .track({ number: NUMBER });
    await expect(lookup(JSON.stringify({ ordenes: [] }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(text('found.json').replace(NUMBER, 'JCS99000025'))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(JSON.stringify({ error: true, mensaje: 'Error de base de datos' }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(text('found.json').replace('2026-09-09 21:40:00', 'ayer'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>Not Acceptable</html>', { status: 406 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(text('not-found.json'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number it cannot be asked for', async () => {
    expect(normalizeJetCargoNumber(' jcs 9900 0017 ')).toBe(NUMBER);
    expect(normalizeJetCargoNumber('b001-12345')).toBe('B001-12345');
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '12', 'ABCDEF', `${NUMBER},${NUMBER}`, `${NUMBER}/1`, '9'.repeat(31), '-1234']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
