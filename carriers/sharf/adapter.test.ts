import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';
import { parseSharfReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const NUMBER = 'SHF26030200001';
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const states = (...rows: [string, string, string][]) => rows.map(([estado, fecha, hora]) => ({ estado, fecha, hora, imageUrl: null }));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sharf', () => {
  it('reads the workflow states and the incident rows the page shows, newest first at their wall clocks', () => {
    const result = parseSharfReply(found, ' shf26030200001 ');
    expect(result.events!.map(({ time, local_time, provider_code, description, stage }) => [time ?? local_time, provider_code, description, stage])).toEqual([
      ['2026-03-05T10:32:00', undefined, 'SE ENTREGO PAQUETE', 'delivered'],
      ['2026-03-05T10:32:00', 'ETC', 'El paquete ha sido entregado al destinatario.', 'delivered'],
      ['2026-03-05T08:05:00', 'ERU', 'Estamos en camino al domicilio de destino.', 'out_for_delivery'],
      ['2026-03-04T13:47:00', 'NEN', 'No pudimos entregar el paquete.', 'failed_attempt'],
      ['2026-03-04T08:12:00', 'ERU', 'Estamos en camino al domicilio de destino.', 'out_for_delivery'],
      ['2026-03-04T07:30:00', 'PRG', 'Tu paquete ha sido programado para ser entregado.', 'in_transit'],
      ['2026-03-03T18:20:00', undefined, 'PAQUETE EN TRANSITO', 'in_transit'],
      ['2026-03-03T11:05:00', undefined, 'RECOGIDO A (EN)', 'accepted'],
      ['2026-03-03T11:05:00', 'REC', 'Hemos recogido el paquete del domicilio de origen.', 'accepted'],
      ['2026-03-03T09:40:00', 'ERR', 'Estamos yendo a recoger el paquete.', 'registered'],
      ['2026-03-02T09:15:22.000Z', undefined, 'La orden de envío ha sido creada.', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'SE ENTREGO PAQUETE', last_update: null, last_update_local: '2026-03-05T10:32:00', expected_delivery: null,
      unread_estimates: ['data.entrega_estimada'] });
    // The rows name nobody; the sender's address, the motives and the photos are never read.
    expect(JSON.stringify(result.events)).not.toMatch(/EJEMPLO/);
    expect(JSON.stringify(result)).not.toMatch(/AV\. EJEMPLO|ALMACEN|MIRAFLORES|example\.com|AUSENTE/);
  });

  it('reads the sender’s name and the recipient’s name and address from the order’s two ends', () => {
    const result = parseSharfReply(found, NUMBER);
    expect(result).toMatchObject({ sender_name: 'EJEMPLO REMITENTE', receiver_name: 'EJEMPLO DESTINATARIO', receiver_address: 'JR. EJEMPLO 200\nSURCO' });
    for (const own of ['EJEMPLO DESTINATARIO', 'JR. EJEMPLO 200']) expect(viewerText(result), own).not.toContain(own);
    const ends = (to: Record<string, unknown> | null) => parseSharfReply(withData({ pedido_saio: { ...reply.data.pedido_saio,
      detallePedido: to ? [{ orden: 2, ...to }] : null } }), NUMBER);
    for (const field of ['sender_name', 'receiver_name', 'receiver_address']) {
      expect(ends(null), field).not.toHaveProperty(field);
      expect(ends({ contacto: '', direccion: ' ', distrito: null }), field).not.toHaveProperty(field);
    }
    // A Punto Sharf's address isn't the recipient's.
    expect(ends({ direccion: 'JR. EJEMPLO 200', puntoScharff: {} })).not.toHaveProperty('receiver_address');
    expect(ends({ direccion: 'JR. EJEMPLO 200', puntoScharff: {} })).not.toHaveProperty('pickup_point');
  });

  it('reads the Punto Sharf a parcel was collected at, the first attempt’s or the second’s, and not before it gets there', () => {
    const point = { orden: 2, contacto: 'EJEMPLO DESTINATARIO', direccion: 'AV. EJEMPLO 300', distrito: { descripcion: 'LINCE' },
      puntoScharff: { nombre: 'Punto Sharf Ejemplo', direccion: 'AV. EJEMPLO 300' } };
    const read = (detallePedido: unknown[]) => parseSharfReply(withData({ pedido_saio: { ...reply.data.pedido_saio, detallePedido } }), NUMBER);
    expect(read([point]).pickup_point).toBe('Punto Sharf Ejemplo\nAV. EJEMPLO 300\nLINCE');
    expect(read([point])).not.toHaveProperty('receiver_address');
    const moving = parseSharfReply(withData({ pedido_saio: { ...reply.data.pedido_saio, detallePedido: [point] },
      workflow_saio: reply.data.workflow_saio.slice(0, 3), sinamet_data: null }), NUMBER);
    expect(moving.current_stage).toBe('in_transit');
    expect(moving).not.toHaveProperty('pickup_point');
    expect(read([{ orden: 2, direccion: 'JR. EJEMPLO 200' }, { ...point, orden: 3 }]))
      .toMatchObject({ receiver_address: 'JR. EJEMPLO 200', pickup_point: 'Punto Sharf Ejemplo\nAV. EJEMPLO 300\nLINCE' });
  });

  it('reads EAG as the drop-off at the origin Punto Sharf until the parcel moves, then as its arrival at the destination one', () => {
    const result = parseSharfReply(withData({ sinamet_data: null, workflow_saio: states(['RES', '02/03/2026', '10:00'], ['EAG', '02/03/2026', '10:01'],
      ['CAN', '02/03/2026', '11:00'], ['RCS', '03/03/2026', '09:00'], ['EAP', '04/03/2026', '08:00'], ['EAG', '04/03/2026', '12:00'], ['XYZ', '04/03/2026', '12:30']) }), NUMBER);
    expect(result.events!.map(({ provider_code, description, stage }) => [provider_code, description, stage])).toEqual([
      ['XYZ', 'XYZ', undefined],
      ['EAG', 'El Punto Sharf de destino ha recibido tu paquete. Ya puedes ir a recogerlo.', 'ready_for_pickup'],
      ['EAP', 'Estamos en camino al destino.', 'out_for_delivery'],
      ['RCS', 'Hemos recogido el paquete del Punto Sharf de origen.', 'accepted'],
      ['CAN', 'El envío fue cancelado.', 'exception'],
      ['EAG', 'El Punto Sharf de origen ha recibido el paquete.', 'accepted'],
      ['RES', 'El Punto Sharf de origen ha recibido el paquete.', 'accepted'],
      [undefined, 'La orden de envío ha sido creada.', 'registered'],
    ]);
    // A state the script does not name keeps no stage, and the newest staged one leads.
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'XYZ' });
  });

  it('reads the way back, up to the wait at the origin Punto Sharf, as a return under way and its end as returned', () => {
    const way = (...rows: [string, string, string][]) => parseSharfReply(withData({ sinamet_data: null, workflow_saio: states(...rows) }), NUMBER);
    const back = way(['ERD', '05/03/2026', '09:00'], ['EAD', '06/03/2026', '10:00']);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events!.slice(0, 2).map(({ provider_code, stage, return_state }) => [provider_code, stage, return_state]))
      .toEqual([['EAD', 'exception', 'under_way'], ['ERD', 'exception', 'under_way']]);
    expect(way(['EAD', '06/03/2026', '10:00'], ['ETD', '07/03/2026', '11:00'])).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('reads the unknown guide as not found, an order without rows as no history, and a refusal or another guide as inconclusive', () => {
    expect(() => parseSharfReply(missing, 'SHZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const bare = { ...reply.data.pedido_saio, fechaCreacion: null };
    expect(() => parseSharfReply(withData({ pedido_saio: bare, workflow_saio: [], sinamet_data: {} }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const created = parseSharfReply(withData({ pedido_saio: { ...bare, fechaCreacion: '2026-03-02T04:15:22' }, workflow_saio: [], sinamet_data: {} }), NUMBER);
    expect(created).toMatchObject({ status: 'pending', current_stage: 'registered', last_update_local: '2026-03-02T04:15:22' });
    expect(() => parseSharfReply(found, 'SHF26030200002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSharfReply(JSON.stringify({ status: 500, message: 'Error', data: {}, error: true }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 200, data: {} }), withData({ pedido_saio: { ...reply.data.pedido_saio, codigo: null } }),
      withData({ workflow_saio: {} }), withData({ workflow_saio: ['ETC'] }), withData({ workflow_saio: [{ fecha: '05/03/2026', hora: '10:32' }] }),
      withData({ workflow_saio: states(['ETC', '2026-03-05', '10:32']) }), withData({ workflow_saio: states(['ETC', '31/02/2026', '10:32']) }),
      withData({ workflow_saio: states(['ETC', '05/03/2026', '25:32']) })]) {
      expect(() => parseSharfReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the guide alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'shzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('SHZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ guide: 'SHZZ00000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['SHF2603;0001', 'ABCDEFGH', 'SHF260302000012', 'INV12345']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Cannot POST</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  });
});
