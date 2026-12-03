import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, API } from './adapter.js';
import { parseLiftitReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const returned = fixture('returned.json');
const missing = fixture('not-found.json');
const missingOrder = fixture('order-not-found.json');
const reply = JSON.parse(delivered);
const DELIVERED = reply.data.uuid as string;
const RETURNED = JSON.parse(returned).data.uuid as string;
const withTask = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Liftit', () => {
  it('reads a delivered task’s steps newest first, staged by the page’s steps and its status code', () => {
    const result = parseLiftitReply(delivered, ` ${DELIVERED.toLowerCase()} `);
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2020-07-16T18:47:01.000Z', 'Entregado', 'delivered'],
      ['2020-07-16T17:17:54.000Z', 'En el sitio de entrega', 'out_for_delivery'],
      ['2020-07-16T17:17:50.000Z', 'En tránsito', 'out_for_delivery'],
      ['2020-07-16T13:49:38.000Z', 'Transportador asignado', 'registered'],
      ['2020-07-16T13:49:16.000Z', 'Producto en bodega', 'registered'],
    ]);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      provider_code: '4', last_status_text: 'Tu pedido fue entregado.', last_update: '2020-07-16T18:47:01.000Z', expected_delivery: null,
      delivered_at: '2020-07-16T18:47:01.000Z' }));
  });

  it('reads status 101 as a return at the time the task ended, as the page does', () => {
    const result = parseLiftitReply(returned, RETURNED);
    expect(result.events!.slice(0, 2).map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2022-12-15T19:12:46.000Z', 'Devolución', 'returned'],
      ['2022-12-15T19:08:29.000Z', 'En el sitio de entrega', 'out_for_delivery'],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', provider_code: '101', last_status_text: 'Tu pedido fue devuelto.',
      expected_delivery: null });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.some((event) => event.stage === 'delivered')).toBe(false);
  });

  it('gives an open task its estimate, dates a rescheduling by the last update, reads a time without an offset as UTC, and keeps a cancelled task’s steps', () => {
    const open = parseLiftitReply(withTask({ status: 1, arrive_time: null, delivered_time: null, unload_time: null, going_time: '2020-07-16T17:17:50',
      eta_time: '2020-07-16T18:30:00.123456Z' }), DELIVERED);
    expect(open).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Tu pedido esta en camino.',
      last_update: '2020-07-16T17:17:50.000Z', expected_delivery: '2020-07-16T18:30:00.123Z' });
    const rescheduled = parseLiftitReply(withTask({ status: 102, delivered_time: null, updated_at: '2020-07-16T19:00:00-05:00' }), DELIVERED);
    expect(rescheduled.events![0]).toEqual({ time: '2020-07-17T00:00:00.000Z', description: 'Reprogramación', stage: 'failed_attempt', stage_source: 'carrier_map' });
    expect(rescheduled).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', expected_delivery: '2020-07-16T18:47:01.000Z' });
    const cancelled = parseLiftitReply(withTask({ status: 5, going_time: null, arrive_time: null, delivered_time: null }), DELIVERED);
    expect(cancelled).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Tu pedido se ha cancelado.', expected_delivery: null });
    expect(cancelled.events!.map(({ description }) => description)).toEqual(['Transportador asignado', 'Producto en bodega']);
    const unknown = parseLiftitReply(withTask({ status: 77 }), DELIVERED);
    expect(unknown).toMatchObject({ provider_code: '77', current_stage: 'out_for_delivery', last_status_text: 'En el sitio de entrega' });
  });

  it('reads an unknown task or order as not found, a task without steps or an order without a task as no history, and another task as inconclusive', () => {
    expect(() => parseLiftitReply(missing, 'TZZ00000000000000000L')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLiftitReply(missingOrder, 'OZZ00000000000000000L', 422)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLiftitReply(JSON.stringify({ errors: { code: 1000, message: 'invalid' } }), 'OZZ00000000000000000L', 422))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLiftitReply(withTask({ status: 0, warehouse: null, service: { driver_assignment_time: null }, going_time: null, arrive_time: null,
      delivered_time: null }), DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseLiftitReply(JSON.stringify({ status: 'ok', data: { status: 2046, order: { uuid: 'O0000000000000001L', has_task: false } } }),
      'O0000000000000001L')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseLiftitReply(delivered, RETURNED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLiftitReply(JSON.stringify({ status: 'ok', data: { ...reply.data, order: { uuid: 'O0000000000000002L', has_task: true } } }),
      'O0000000000000001L')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseLiftitReply(JSON.stringify({ status: 'ok', data: { ...reply.data, order: { has_task: true } } }), 'O0000000000000001L'))
      .toMatchObject({ current_stage: 'delivered' });
    expect(() => parseLiftitReply(JSON.stringify({ status: 'error' }), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 'ok' }), withTask({ status: '4' }), withTask({ status: null }),
      withTask({ service: 'x' }), withTask({ going_time: '16/07/2020 17:17' }), withTask({ arrive_time: '2020-02-30T10:00:00Z' })]) {
      expect(() => parseLiftitReply(body, DELIVERED), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the task route for a task code and the order route for an order code, as the page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'tzz0 0000 0000 0000 0000l' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TZZ00000000000000000L')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${API}/show_task?uuid=TZZ00000000000000000L`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET' });
    const orders = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missingOrder, { status: 422 }));
    await expect(adapter(environment(orders)).track({ number: 'OZZ00000000000000000L' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(orders.mock.calls[0]![0])).toBe(`${API}/show_order/OZZ00000000000000000L`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(delivered, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
    for (const number of ['T0;1', 'ABCDEFGH', 'T1', 'T'.repeat(40) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'transport' });
  });
});
