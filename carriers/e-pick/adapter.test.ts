import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseEpickReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withEvents = (events: unknown[]) => withReply({ events });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('E-Pick', () => {
  it('reads the events newest first, once each, worded by the page and staged by their codes', () => {
    const result = parseEpickReply(found, ' tst-0000 0001 ');
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-12T18:42:10.000Z', 'Entregado', 'DELIVERED', 'delivered'],
      ['2026-03-11T19:05:00.000Z', 'No se pudo entregar: Destinatario ausente', 'NOT-DELIVERED', 'failed_attempt'],
      ['2026-03-11T13:10:00.000Z', 'Cambio de dirección de destino', 'ADDRESSEE-ADDRESS-CHANGED', undefined],
      ['2026-03-11T12:30:00.000Z', 'En camino al destinatario', 'SCHEDULED-TO-DELIVERY', 'out_for_delivery'],
      ['2026-03-10T22:15:00.000Z', 'Paquete en nuestra base', 'INVENTORY-ON-BASE', 'in_transit'],
      ['2026-03-10T17:20:00.000Z', 'Paquete retirado', 'PICKEDUP', 'accepted'],
      ['2026-03-09T14:00:00.000Z', 'Envío creado', 'CREATED', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregado', last_update: '2026-03-12T18:42:10.000Z', expected_delivery: null,
      signed_by: 'EXAMPLE RECIPIENT' });
    expect(viewerText(result)).not.toContain('EXAMPLE RECIPIENT');
    expect(result).not.toHaveProperty('expected_delivery_from');
    expect(result).not.toHaveProperty('unread_estimates');
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE REMARK|TITULAR|-34\.6/);
  });

  it('reads a delivery window of two instants that is still ahead, and names one in another form as an estimate not read', () => {
    const window = (eta: Record<string, unknown>, ...newer: unknown[]) => parseEpickReply(withEvents([...newer,
      { estado: 'SCHEDULED-TO-DELIVERY', created_at: '2026-03-12T11:30:00.000Z', ...eta }]), 'TST-0000-0001');
    const instants = { eta_start: '2026-03-12T12:00:00.000Z', eta_end: '2026-03-12T21:00:00.000Z' };
    expect(window(instants)).toMatchObject({ current_stage: 'out_for_delivery',
      expected_delivery_from: '2026-03-12T12:00:00.000Z', expected_delivery: '2026-03-12T21:00:00.000Z' });
    // A failed delivery, a delivery and a scan after the window each end it.
    for (const newer of [{ estado: 'NOT-DELIVERED', created_at: '2026-03-12T19:05:00.000Z' }, { estado: 'DELIVERED', created_at: '2026-03-12T18:00:00.000Z' },
      { estado: 'INVENTORY-ON-BASE', created_at: '2026-03-12T22:00:00.000Z' }]) {
      expect(window(instants, newer), newer.estado).toMatchObject({ expected_delivery: null });
    }
    const hours = window({ eta_start: '11:00', eta_end: '20:00' });
    expect(hours).toMatchObject({ expected_delivery: null, unread_estimates: ['events.eta_start', 'events.eta_end'] });
    expect(window({ eta_start: 7, eta_end: {} })).toMatchObject({ expected_delivery: null });
  });

  it('passes over a notice for the stage before it, keeps a time without an offset as a wall clock, and names an unknown code', () => {
    const notice = parseEpickReply(withEvents(reply.events.slice(2)), 'TST-0000-0001');
    expect(notice).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Cambio de dirección de destino' });
    expect(statusMap.gaps.map(({ code }) => code)).toContain('ADDRESSEE-ADDRESS-CHANGED');
    const wall = parseEpickReply(withEvents([{ estado: 'returned to origin', created_at: '2026-03-14 10:32:05' },
      { estado: 'NEW-CODE', created_at: '2026-03-14T09:00' }]), 'TST-0000-0001');
    expect(wall.events).toEqual([
      { local_time: '2026-03-14T10:32:05', description: 'Retorna a origen', provider_code: 'RETURNED-TO-ORIGIN', stage: 'returned', stage_source: 'carrier_map' },
      { local_time: '2026-03-14T09:00:00', description: 'NEW-CODE', provider_code: 'NEW-CODE' },
    ]);
    expect(wall).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: null, last_update_local: '2026-03-14T10:32:05' });
    const offset = parseEpickReply(withEvents([{ estado: 'NEW-CODE', created_at: '2026-03-14T09:00:00-03:00' }]), 'TST-0000-0001');
    expect(offset).toMatchObject({ status: 'unknown', last_status_text: 'NEW-CODE', last_update: '2026-03-14T12:00:00.000Z' });
    expect(offset).not.toHaveProperty('current_stage');
  });

  it('reads the page’s message for an unknown number as not found, another message without events as no history, and none as inconclusive', () => {
    expect(() => parseEpickReply(missing, 'ZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEpickReply(withReply({ events: [], message: 'EN CAMINO. Tu paquete está en viaje.', stage: 'travel' }), 'TST-0000-0001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseEpickReply(JSON.stringify({ events: [] }), 'TST-0000-0001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', '{}', withReply({ events: {} }), withEvents(['x']), withEvents([{ created_at: '2026-03-14T10:32:05Z' }]),
      withEvents([{ estado: 'CREATED', created_at: '14/03/2026 10:32' }]), withEvents([{ estado: 'CREATED', created_at: '2026-02-30T10:32:00Z' }])]) {
      expect(() => parseEpickReply(body, 'TST-0000-0001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number in the path as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}ZZ0000000001`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TST-0000-0001')).resolves.toMatchObject({ known: true });
    for (const number of ['TST/0001', 'ABCD', 'A'.repeat(31), 'TST_00001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TST-0000-0001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"errors":"Item ID: tracking Not Found"}', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TST-0000-0001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
