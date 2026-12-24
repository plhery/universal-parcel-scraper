import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseMoovaReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const ID = reply.id as string;
const UNKNOWN = '00000000-0000-4000-8000-000000000001';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const row = (status: string, created_at: string, details: unknown = null, id?: number) => ({ id, status, created_at, details });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Moova', () => {
  it('reads the status history newest first as UTC instants, staged by its codes, without the courier or the receiver', () => {
    const result = parseMoovaReply(found, ID.toUpperCase());
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2024-04-13T00:27:36.000Z', 'Envío entregado', 'DELIVERED', 'delivered'],
      ['2024-04-12T20:26:51.000Z', 'Moover en viaje hacia destino', 'INTRANSIT', 'out_for_delivery'],
      ['2024-04-12T20:26:51.000Z', 'Envío recogido en origen', 'PICKEDUP', 'accepted'],
      ['2024-04-12T20:23:54.000Z', 'El Moover ya está en origen', 'ATPICKUPPOINT', 'registered'],
      ['2024-04-12T17:51:43.000Z', 'Moover en viaje hacia origen', 'CONFIRMED', 'registered'],
      ['2024-04-12T17:25:01.000Z', 'Listo para ser programado', 'READY', 'registered'],
      ['2024-04-12T03:40:23.000Z', 'Esperando el paquete', 'DRAFT', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Envío entregado', last_update: '2024-04-13T00:27:36.000Z', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/courier|receiver|lat|lng/i);
  });

  it('words an incidence by its reason, reads an absent recipient as a failed attempt, and adds the creation the page shows', () => {
    const incidence = (reason: string) => parseMoovaReply(withReply({ status: 'INCIDENCE', status_history: [
      row('INCIDENCE', '2024-04-13 00:27:36', { reason, courierPosition: { lat: '0', lng: '0' } }, 2),
      row('INTRANSIT', '2024-04-12 20:26:51', null, 1)] }), ID);
    const absent = incidence('absent_client');
    expect(absent).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'En incidencia: Cliente ausente' });
    expect(absent.events!.map((event) => event.provider_code)).toEqual(['INCIDENCE', 'INTRANSIT', 'DRAFT']);
    expect(absent.events![2]).toMatchObject({ time: '2024-04-12T03:40:23.000Z', description: 'Esperando el paquete' });
    expect(incidence('incorrect_address')).toMatchObject({ current_stage: 'exception', last_status_text: 'En incidencia: Dirección errónea' });
    expect(incidence('Some text')).toMatchObject({ current_stage: 'exception', last_status_text: 'En incidencia' });
    const reverse = parseMoovaReply(withReply({ status: 'DRAFT', status_history: [], shipping_type: { id: 2, name: 'reverse' } }), ID);
    expect(reverse).toMatchObject({ current_stage: 'registered', last_status_text: 'Creado en el sistema' });
    const unknownCode = parseMoovaReply(withReply({ status: 'ATDOCK', status_history: [row('ATDOCK', '2024-04-13 01:00:00'), row('PICKEDUP', '2024-04-12 20:26:51')] }), ID);
    expect(unknownCode).toMatchObject({ current_stage: 'accepted', last_status_text: 'ATDOCK' });
    expect(unknownCode.events![0]).not.toHaveProperty('stage');
  });

  it('reads the sender, the recipient, the courier who brings the parcel and who took it, but not of a return pickup', () => {
    const people = { to_contact: 'Ana Ejemplo', address_to: { formatted_address: 'Calle Inventada 123, Villa Ejemplo, Argentina', lat: '0', lng: '0' }, to_extra: 'Piso 2',
      to_country_iso_code: 'AR', company: { name: 'Tienda Ejemplo' }, courier: { name: 'Bruno Inventado' } };
    const handed = { receiver_first_name: 'Carla', receiver_last_name: 'Vecina', receiver_uid: '00000000', receiver_phone: '000', receiver_type_id: 2 };
    const at = (status: string, fields: Record<string, unknown> = {}) => parseMoovaReply(withReply({ ...people, status,
      status_history: [row(status, '2024-04-13 00:27:36', status === 'DELIVERED' ? handed : null, 2)], ...fields }), ID);
    const delivered = at('DELIVERED');
    expect(delivered).toMatchObject({ sender_name: 'Tienda Ejemplo', receiver_name: 'Ana Ejemplo', receiver_address: 'Calle Inventada 123, Villa Ejemplo, Argentina (Piso 2)',
      destination_country: 'AR', courier_name: 'Bruno Inventado', signed_by: 'Carla Vecina' });
    for (const kept of ['Ana Ejemplo', 'Calle Inventada', 'Bruno Inventado', 'Carla Vecina']) expect(viewerText(delivered)).not.toContain(kept);
    expect(at('INTRANSIT')).toMatchObject({ courier_name: 'Bruno Inventado' });
    // The same courier collects the parcel from the company first.
    expect(at('CONFIRMED')).not.toHaveProperty('courier_name');
    const none = at('DELIVERED', { to_contact: '', address_to: null, to_extra: null, to_country_iso_code: null, company: null, courier: null, status_history: [row('DELIVERED', '2024-04-13 00:27:36')] });
    for (const result of [none, at('DELIVERED', { shipping_type: { id: 2, name: 'reverse' } })]) {
      for (const field of ['sender_name', 'receiver_name', 'receiver_address', 'destination_country', 'courier_name', 'signed_by']) expect(result).not.toHaveProperty(field);
    }
  });

  it('reads a 404 naming the id as not found, a shipment without rows or creation as no history, and another shipment as inconclusive', () => {
    expect(() => parseMoovaReply(missing, UNKNOWN, 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMoovaReply(missing, '00000000-0000-4000-8000-000000000002', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const route = JSON.stringify({ status: 'error', code: 0, message: `The route guest/shippingz/${UNKNOWN} could not be found.` });
    for (const body of [route, '<html>Not Found</html>']) {
      expect(() => parseMoovaReply(body, UNKNOWN, 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    }
    expect(() => parseMoovaReply(withReply({ status_history: [], created_at: null }), ID)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMoovaReply(withReply({ id: UNKNOWN }), ID)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMoovaReply(JSON.stringify({ status: 'error', message: 'Error' }), ID)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 'DELIVERED' }), withReply({ status_history: {} }), withReply({ status_history: ['x'] }),
      withReply({ status_history: [row('DELIVERED', '13/04/2024 00:27')] }), withReply({ status_history: [row('DELIVERED', '2024-02-30 10:32:00')] }),
      withReply({ status_history: [row('delivered now', '2024-04-13 00:27:36')] })]) {
      expect(() => parseMoovaReply(body, ID), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the id alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: UNKNOWN.toUpperCase().replaceAll('-', '') })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl(UNKNOWN));
    const asked = new URL(String(url));
    expect(asked.pathname).toBe(`/guest/shippings/${UNKNOWN}`);
    expect(asked.searchParams.getAll('includes[]')).toEqual(['courier', 'company', 'status_history', 'shipping_type']);
    expect(asked.searchParams.get('fields')).toBe('id,to_contact,address_to,to_extra,to_country_iso_code,company,courier,status,status_history,created_at,company.name,courier.name,shipping_type');
    expect(init).not.toHaveProperty('method');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(ID)).resolves.toMatchObject({ known: true });
    for (const number of ['64cdaa80-f87e-11ee-b920', 'not-a-uuid', `${ID}0`, ID.replace('6', 'g')]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: ID })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }));
    await expect(adapter(environment(refused)).track({ number: ID })).rejects.toMatchObject({ kind: 'transport' });
  });
});
