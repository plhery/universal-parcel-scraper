import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { isDyloNotFound, parseDyloReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const withGuide = (fields: Record<string, unknown>) => withData({ guide: { ...reply.data.guide, ...fields } });
const scan = (fields: Record<string, unknown>) => withData({ events: [{ date: '2026-03-04', time: '06:12', description: 'En tránsito', ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Dylo Express', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by their wording, and the stage from the guide status', () => {
    const result = parseDyloReply(found, ' dyl-26030201 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-05T13:22:00', 'Entregado', 'delivered'],
      ['2026-03-05T08:05:00', 'En reparto', 'out_for_delivery'],
      ['2026-03-04T06:12:00', 'En tránsito a plaza destino', 'in_transit'],
      ['2026-03-02T17:40:00', 'Paquete recolectado', undefined],
      ['2026-03-02T09:14:00', 'Guía creada', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado', last_update: null, last_update_local: '2026-03-05T13:22:00', expected_delivery: null,
      receiver_address: 'SALTILLO, COAHUILA', service_name: 'TERRESTRE' });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
  });

  it('reads the guide status the app lists, leaves the scans to stage the rest, and keeps names out', () => {
    const named = { origin: { name: 'Example Sender', city: 'MONTERREY', state: 'NUEVO LEON' }, destination: { name: 'Example Receiver', city: 'SALTILLO', state: 'COAHUILA' } };
    const reparto = parseDyloReply(withData({ ...named, guide: { ...reply.data.guide, estatus: ' en  reparto ' } }), 'DYL-26030201');
    expect(reparto).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(JSON.stringify(reparto)).not.toMatch(/Example|MONTERREY|PAQUETE/);
    const bare = parseDyloReply(withData({ destination: { city: null, state: 'COAHUILA' }, guide: { ...reply.data.guide, servicio: {} } }), 'DYL-26030201');
    expect(bare.receiver_address).toBe('COAHUILA');
    expect(bare).not.toHaveProperty('service_name');
    expect(parseDyloReply(withData({ destination: 'x' }), 'DYL-26030201')).not.toHaveProperty('receiver_address');
    expect(parseDyloReply(withGuide({ estatus: 'DEVOLUCION' }), 'DYL-26030201')).toMatchObject({ current_stage: 'returned' });
    expect(parseDyloReply(withGuide({ estatus: 'CANCELADA' }), 'DYL-26030201')).toMatchObject({ current_stage: 'exception' });
    expect(parseDyloReply(withGuide({ estatus: 'OTRO' }), 'DYL-26030201')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    // The tracker may write the guide with or without its hyphen.
    expect(parseDyloReply(withGuide({ numero_guia: 'DYL26030201' }), 'DYL-26030201').events).toHaveLength(5);
    const clocks = parseDyloReply(withData({ events: [{ date: '04/03/2026', time: '6:12 p. m.', description: 'En tránsito' }, { date: '04-03-2026', time: '12:05:09 AM', description: 'Salida' }] }), 'DYL-26030201');
    expect(clocks.events!.map((event) => event.local_time)).toEqual(['2026-03-04T18:12:00', '2026-03-04T00:05:09']);
  });

  it('reads the tracker message as not found, a guide without scans as no history, and a refusal or another guide as inconclusive', () => {
    expect(isDyloNotFound(missing)).toBe(true);
    expect(isDyloNotFound('{"valid":false,"statusCode":404,"error":"Not Found","message":"Cannot GET /api/v1/x","path":"/api/v1/x"}')).toBe(false);
    expect(isDyloNotFound('<html></html>')).toBe(false);
    expect(() => parseDyloReply(missing, 'DYL-00000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDyloReply(withData({ events: [] }), 'DYL-26030201')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDyloReply(withData({ events: undefined }), 'DYL-26030201')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDyloReply(found, 'DYL-26030202')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDyloReply(JSON.stringify({ valid: false, message: 'Error interno', data: null }), 'DYL-26030201')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ valid: true, data: null }), withData({ guide: 'x' }), withData({ events: {} }),
      withData({ events: ['x'] }), scan({ date: 'ayer' }), scan({ time: '25:00' }), scan({ date: '2026-02-30' }), scan({ date: '31/04/2026' }),
      scan({ time: '13:05 p. m.' })]) {
      expect(() => parseDyloReply(body, 'DYL-26030201'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the guide in the path as the app does, reads its 404 message as not found, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'dyl0000 0000' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('DYL-00000000')).resolves.toEqual({ known: false });
    await expect(tracker.track({ number: 'ALMEX-12345678' })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[0]!;
    // The hyphen the tracker's example writes after DYL, which the shared normalization drops, is put back.
    expect(String(url)).toBe(`${LOOKUP}DYL-00000000`);
    expect(String(fetcher.mock.calls[2]![0])).toBe(`${LOOKUP}ALMEX-12345678`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('DYL-26030201')).resolves.toMatchObject({ known: true, finished: true });
    for (const number of ['DYL/26030201', 'ABCDEFGH', 'DYL-1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'DYL-26030201' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"valid":false,"statusCode":404,"error":"Not Found","message":"Cannot GET /api/v1/tracking/DYL-26030201"}', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'DYL-26030201' })).rejects.toMatchObject({ kind: 'transport' });
    const login = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(login)).track({ number: 'DYL-26030201' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
