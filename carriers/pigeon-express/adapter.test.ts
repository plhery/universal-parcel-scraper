import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePigeonReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const result = reply.results[0];
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, results: [{ ...result, data: { ...result.data, ...fields } }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pigeon Express', () => {
  it('reads the history newest first at its wall clocks, staged by the status codes, and keeps a delivery under a complaint', () => {
    const parsed = parsePigeonReply(found, ' 4000 0000 0101 ');
    expect(parsed.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage]))
      .toEqual([
        ['2026-03-14T10:02:00', undefined, 'Рекламация', 'complaint', 'pending'],
        ['2026-03-13T11:26:00', 'Пловдив', 'Взета от получателя', 'shipment_delivered_to_recipient', 'delivered'],
        ['2026-03-12T17:20:00', 'Офис Пловдив', 'Доставена до офис', 'shipment_delivered_to_office', 'ready_for_pickup'],
        ['2026-03-12T13:47:00', 'Пловдив', 'Неуспешен опит за доставка', 'shipment_delivery_attempt_failed', 'failed_attempt'],
        ['2026-03-12T08:05:00', 'Пловдив', 'В доставка', 'shipment_in_delivery', 'out_for_delivery'],
        ['2026-03-11T06:31:00', 'Пловдив', 'В сортировъчен център', 'shipment_in_sorting_center', 'in_transit'],
        ['2026-03-10T16:02:00', 'София', 'Приета в офис', 'shipment_accepted_in_office', 'accepted'],
        ['2026-03-10T09:14:00', 'София', 'Регистрирана пратка', 'shipment_registered', 'registered'],
      ]);
    expect(parsed).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Рекламация', last_update: null, last_update_local: '2026-03-14T10:02:00', expected_delivery: null });
    expect(parsed.events!.every((event) => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    // The office that accepted the parcel is no pickup point.
    expect(JSON.stringify(parsed)).not.toContain('Примерна');
    expect(parsePigeonReply(found.replace(/"400000000101"/u, '"400000000101-1"'), '400000000101-1').events).toHaveLength(8);
  });

  it('reads the weight and the office the parcel waits at or was collected from', () => {
    const at = (last: number, fields: Record<string, unknown> = {}) => parsePigeonReply(withData({ history: result.data.history.slice(0, last)
      .map((event: Record<string, unknown>) => (event.status_code === 'shipment_delivered_to_office' ? { ...event, ...fields } : event)) }), '400000000101');
    expect(at(8)).toMatchObject({ current_stage: 'delivered', weight_kg: 1 });
    const waiting = at(6, { office_address: 'ул. Измислена 2, Пловдив' });
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Офис Пловдив\nул. Измислена 2, Пловдив' });
    expect(at(7)).toMatchObject({ current_stage: 'delivered', pickup_point: 'Офис Пловдив' });
    expect(at(6, { office: null, location: 'Пловдив' })).not.toHaveProperty('pickup_point');
    expect(at(4)).not.toHaveProperty('pickup_point');
    expect(parsePigeonReply(withData({ total_weight: '0.000' }), '400000000101')).not.toHaveProperty('weight_kg');
  });

  it('names a linked event as the page does, leaves an unknown code unstaged, keeps the reply\'s order in a shared minute and reads the expected date', () => {
    const parsed = parsePigeonReply(withData({ expected_delivery_date: '16.03.2026', history: [
      { status_code: 'shipment_accepted_in_office', status_name: 'Приета в офис', date: '2026-03-10 16:02:00', location: 'София' },
      { status_code: 'shipment_redirected', operation: 'DELIVERY: 400000000202', linked_ref: '400000000202', linked_type: 'REDIRECT', date: '2026-03-11 09:00' },
      { status_code: 'shipment_new_code', status_name: 'Доставена', date: '11.03.2026 09:00' },
    ] }), '400000000101');
    expect(parsed.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Доставена', undefined, undefined],
      ['Пренасочена', 'in_transit', 'carrier_map'],
      ['Приета в офис', 'accepted', 'carrier_map'],
    ]);
    expect(parsed).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Доставена', expected_delivery: '2026-03-16' });
    expect(JSON.stringify(parsed)).not.toContain('400000000202');
    const waiting = parsePigeonReply(withData({ expected_delivery_date: '16.03.2026', history: [result.data.history[0]] }), '400000000101');
    expect(waiting).toMatchObject({ current_stage: 'registered', expected_delivery: '2026-03-16' });
    const own = parsePigeonReply(withData({ status_code: 'shipment_cancelled', history: [result.data.history[0]] }), '400000000101');
    expect(own).toMatchObject({ current_stage: 'exception', expected_delivery: null });
    expect(statusMap.stage('shipment_untracked', '')).toBe('exception');
    expect(statusMap.stage('shipment_redirection_requested', '')).toBe('pending');
  });

  it('reads the tracker\'s not-found message as not found, a shipment without history as no history, and another answer as inconclusive', () => {
    expect(() => parsePigeonReply(missing, '400000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePigeonReply(missing, '400000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePigeonReply(withData({ history: [] }), '400000000101')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePigeonReply(withData({ tracking_number: '400000000303' }), '400000000101')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const refused = missing.replace(/"message":"[^"]*"/u, '"message":"Too many attempts"');
    expect(() => parsePigeonReply(refused, '400000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePigeonReply(JSON.stringify({ success: false, message: 'error' }), '400000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ success: true, results: {} }), withData({ history: {} }), withData({ history: ['x'] }),
      JSON.stringify({ ...reply, results: [{ ...result, data: 'x' }] }), withData({ history: [{ status_name: 'В доставка', date: '12/03/2026 08:05' }] }),
      withData({ history: [{ status_name: 'В доставка', date: '2026-02-30 08:05' }] })]) {
      expect(() => parsePigeonReply(body, '400000000101'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '4000 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('400000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ tracking_code: '400000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('400000000101')).resolves.toMatchObject({ known: true });
    for (const number of ['40000000010A', '12345', '400000000101-1234']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '400000000101' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const expired = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 419 }));
    await expect(adapter(environment(expired)).track({ number: '400000000101' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
