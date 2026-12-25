import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, API } from './adapter.js';
import { credifinParties, DELIVERED_WORDING, parseCredifinEvents, parseCredifinShipment } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shipment = fixture('guia-found.json');
const missing = fixture('guia-not-found.json');
const history = fixture('seguimiento-found.json');
const empty = fixture('seguimiento-empty.json');
const CODE = '120212210008415430';
const LABEL = '120212218233556';
const guia = JSON.parse(shipment);
const tracking = JSON.parse(history);
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...guia, data: { ...guia.data, guia_info: { ...guia.data.guia_info, ...fields } } });
const withHistory = (fields: Record<string, unknown>) => JSON.stringify({ ...tracking, data: { ...tracking.data, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replies = (guiaReply: Response, historyReply?: Response) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  (String(url).includes('/guia/') ? guiaReply.clone() : (historyReply ?? new Response(history)).clone()));

describe('Credifin', () => {
  it('follows the package asked for, else the shipment\'s first, and only for its own number', () => {
    expect(parseCredifinShipment(shipment, CODE)).toBe(LABEL);
    expect(parseCredifinShipment(withShipment({ guias_detalles_bulto: [{ etiqueta: '120212218233555' }, { etiqueta: LABEL }] }), LABEL)).toBe(LABEL);
    expect(parseCredifinShipment(withShipment({ guias_detalles_bulto: [{ etiqueta: 120212218233555 }, { etiqueta: LABEL }] }), CODE)).toBe('120212218233555');
    expect(() => parseCredifinShipment(shipment, '120212210008415431')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCredifinShipment(withShipment({ guias_detalles_bulto: [] }), CODE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCredifinShipment(missing, CODE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCredifinShipment(JSON.stringify({ status: 'error', message: 'Error interno', data: {} }), CODE))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the events newest first at their wall clocks, once each, staged by Credifin\'s wording, without personal details', () => {
    const result = parseCredifinEvents(history, LABEL);
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2025-04-16T09:46:07', 'Quilmes', 'En Distribución Domiciliaria.', 'out_for_delivery'],
      ['2025-04-15T12:45:41', 'Nodo GBA Sur', 'En Centro de Distribución Nodo GBA Sur.', 'in_transit'],
      ['2025-04-15T12:25:51', 'Nodo GBA Sur', 'En Centro de Distribución Nodo GBA Sur.', 'in_transit'],
      ['2025-04-15T02:53:12', undefined, 'Tu envío está en camino.', 'in_transit'],
      ['2025-04-15T02:42:45', 'Nodo Rosario', 'En Centro de Distribución Nodo Rosario.', 'in_transit'],
      ['2025-04-14T11:06:07', undefined, 'Tu envío está en camino.', 'in_transit'],
      ['2025-04-14T11:00:41', 'Nodo Resistencia', 'En Centro de Distribución Nodo Resistencia.', 'in_transit'],
      ['2025-04-11T15:56:21', 'Nodo Resistencia', 'En Centro de Distribución Nodo Resistencia.', 'in_transit'],
      ['2025-04-11T15:37:27', 'Nodo Resistencia', 'En Centro de Distribución Nodo Resistencia.', 'in_transit'],
      ['2025-04-11T07:52:36', undefined, 'Tu envío está en camino.', 'in_transit'],
      ['2025-04-08T14:45:42', 'Posadas', 'En Sucursal Origen Posadas.', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'En Distribución Domiciliaria.', last_update: null, last_update_local: '2025-04-16T09:46:07', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // Only scans at a branch or a hub have a point; the ones on the road name no place.
    expect(result.events!.filter((event) => event.point).map((event) => event.location)).toEqual(
      ['Nodo GBA Sur', 'Nodo GBA Sur', 'Nodo Rosario', 'Nodo Resistencia', 'Nodo Resistencia', 'Nodo Resistencia', 'Posadas']);
    expect(result.events!.at(-1)!.point).toEqual({ latitude: -27.3913, longitude: -55.9269 });
    const atTheDoor = withHistory({ tracking: [{ ...tracking.data.tracking[0], latitud: '-34.7', longitud: '-58.3' }] });
    expect(parseCredifinEvents(atTheDoor, LABEL).events![0]).not.toHaveProperty('point');
    const twice = withHistory({ tracking: [tracking.data.tracking[0], tracking.data.tracking[0]] });
    expect(parseCredifinEvents(twice, LABEL).events).toHaveLength(1);
    const delivered = parseCredifinEvents(withHistory({ entrega: { fecha: '2025-04-16T15:10:00', recibe: 'NOMBRE EJEMPLO' } }), LABEL);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: DELIVERED_WORDING, last_update_local: '2025-04-16T15:10:00',
      signed_by: 'NOMBRE EJEMPLO' });
    expect(viewerText(delivered)).not.toContain('EJEMPLO');
    const taken = (recibe: string) => parseCredifinEvents(withHistory({ entrega: { fecha: '2025-04-16T15:10:00', recibe } }), LABEL);
    expect(taken('-')).not.toHaveProperty('signed_by');
    expect(taken('Titular').signed_by).toBe('Recipient');
    expect(result).not.toHaveProperty('signed_by');
    const state = withHistory({ tracking: [{ ...tracking.data.tracking[0], estado: 'Entregado', fecha: '2025-04-16T15:10:00' }] });
    expect(parseCredifinEvents(state, LABEL)).toMatchObject({ current_stage: 'delivered', last_status_text: 'En Distribución Domiciliaria.' });
  });

  it('stages every wording its statuses.json records, the hub and branch ones with their place', () => {
    for (const { wording, stage } of statuses.entries) expect(statusMap.stage(null, wording), wording).toBe(stage);
    expect(statusMap.stage(null, 'En Sucursal Origen Posadas.')).toBe('accepted');
    expect(statusMap.stage(null, 'En Sucursalero')).toBeUndefined();
  });

  it('reads a package without events as no history, a history for another package or a refusal as inconclusive, and refuses replies it cannot read', () => {
    expect(() => parseCredifinEvents(empty, LABEL)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCredifinEvents(history, '120212218233555')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCredifinEvents(JSON.stringify({ status: 'error', message: 'Error', data: {} }), LABEL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 'success', data: null }), withHistory({ tracking: {} }), withHistory({ tracking: ['x'] }),
      withHistory({ entrega: 'si' }), withHistory({ tracking: [{ ...tracking.data.tracking[0], fecha: '16/04/2025 09:46' }] }),
      withHistory({ tracking: [{ ...tracking.data.tracking[0], fecha: '2025-02-30T09:46:07' }] })]) {
      expect(() => parseCredifinEvents(body, LABEL), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of ['<html></html>', JSON.stringify({ status: 'success', data: {} }), withShipment({ guias_detalles_bulto: [{}] })]) {
      expect(() => parseCredifinShipment(body, CODE), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes the sender\'s name and the recipient\'s name and address from the shipment, and no phone or branch', async () => {
    const result = await adapter(environment(replies(new Response(shipment)))).track({ number: CODE });
    expect(result).toMatchObject({ sender_name: 'REMITENTE EJEMPLO', receiver_name: 'DESTINATARIO EJEMPLO', receiver_address: 'CALLE EJEMPLO 200' });
    expect(JSON.stringify(result)).not.toMatch(/0000000000|CALLE EJEMPLO 100|Sucursal Ejemplo/);
    expect(viewerText(result)).not.toMatch(/DESTINATARIO|CALLE/);
    expect(credifinParties(withShipment({ onombre: null, dnombre: '', ddomicilio: null }))).toEqual({});
  });

  it('asks the shipment then its package as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = replies(new Response(shipment));
    await expect(adapter(environment(fetcher)).track({ number: '1202-1221-0008-4154-30' })).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`${API}/guia/${CODE}`, 'GET'], [`${API}/seguimiento/${LABEL}`, 'GET'],
    ]);
    await expect(adapter(environment(fetcher)).recognize!(CODE)).resolves.toMatchObject({ known: true });
    const unknown = replies(new Response(missing, { status: 404 }));
    const tracker = adapter(environment(unknown));
    await expect(tracker.track({ number: '120212210000000019' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('120212210000000019')).resolves.toEqual({ known: false });
    expect(unknown.mock.calls.every(([url]) => String(url).includes('/guia/'))).toBe(true);
    for (const number of ['1202122100084154X0', '1234567', '1'.repeat(25)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = replies(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: CODE })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = replies(new Response('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: CODE })).rejects.toMatchObject({ kind: 'transport' });
    const broken = replies(new Response(shipment), new Response('', { status: 403 }));
    await expect(adapter(environment(broken)).track({ number: CODE })).rejects.toMatchObject({ kind: 'transport' });
  });
});
