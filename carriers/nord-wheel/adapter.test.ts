import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizeNordWheelNumber, parseNordWheelReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const number = reply.data.code as string;
const unknown = JSON.parse(missing).data.code as string;
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const missingWith = (fields: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(missing), data: { ...JSON.parse(missing).data, ...fields } });
const NOW = Date.parse('2026-03-12T12:00:00Z');
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Nord Wheel', () => {
  it('reads the request and the handover as milestones newest first, on their days at their terminals, and the status wording', () => {
    const result = parseNordWheelReply(found, number, NOW);
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2025-09-02', 'Санкт-Петербург', 'Выдан', 'delivered'],
      ['2025-09-01', 'Москва Томилино', 'Заявка', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Груз выдан, заказ завершен', last_update: null, last_update_local: '2025-09-02', expected_delivery: null });
    expect(result).not.toHaveProperty('planned_events');
  });

  it('takes a status ahead of the days from its wording, and keeps the expected delivery and a day still to come', () => {
    const cancelled = parseNordWheelReply(withData({ displayStatus: 'Заявка отменена', dateDelivery: null }), number, NOW);
    expect(cancelled).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Заявка отменена', last_update_local: '2025-09-01' });
    const ready = parseNordWheelReply(withData({ displayStatus: 'К выдаче', dateDelivery: null, dateReady: '2026-03-11', plannedDeliveryDate: '12.03.2026' }), number, NOW);
    expect(ready).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: '2026-03-12' });
    expect(ready.events![0]).toMatchObject({ local_time: '2026-03-11', location: 'Санкт-Петербург', description: 'Готов к выдаче' });
    const ahead = parseNordWheelReply(withData({ displayStatus: 'Груз в пути', dateDelivery: null, dateReady: '13.03.2026', plannedDeliveryDate: '13.03.2026' }), number, NOW);
    expect(ahead).toMatchObject({ current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'Груз в пути', expected_delivery: '2026-03-13',
      planned_events: [{ local_time: '2026-03-13', location: 'Санкт-Петербург', description: 'Готов к выдаче', stage: 'ready_for_pickup' }] });
    expect(() => parseNordWheelReply(withData({ dateFence: null, dateDelivery: null, plannedDeliveryDate: '20.03.2026' }), number, NOW))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the tracker\'s unknown waybill as not found, and another waybill, flag or refusal as inconclusive', () => {
    expect(() => parseNordWheelReply(missing, unknown, NOW)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseNordWheelReply(missing, 'НФ-00000002', NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(missingWith({ status: 'N' }), unknown, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(missingWith({ dateFence: '01.09.2025' }), unknown, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(missingWith({ displayStatus: null }), unknown, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(withData({ destination: null }), number, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(JSON.stringify({ status: 'error', message: 'Ошибка' }), number, NOW)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNordWheelReply(JSON.stringify({ status: 'error', error: 'Не удалось пройти проверку на спам, обновите страницу.' }), number, NOW))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read, and a browser check as a challenge', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 'success' }), JSON.stringify({ data: reply.data }),
      withData({ code: 857971 }), withData({ source: ['Москва'] }), withData({ dateFence: '2025/09/01' }), withData({ dateDelivery: '31.09.2025' })]) {
      expect(() => parseNordWheelReply(body, number, NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseNordWheelReply('<html><script src="/__qrator/qauth.js"></script></html>', number, NOW))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('writes the waybill as the tracker asks it, from the full form or the digits alone', () => {
    expect(normalizeNordWheelNumber(' нф-0085 7971 ')).toBe(number);
    expect(normalizeNordWheelNumber('НФ00857971')).toBe(number);
    expect(normalizeNordWheelNumber('857971')).toBe(number);
    for (const raw of ['НФ-12345678', 'NF-00857971', 'НФ-', '0000', 'ПФ-00857971']) {
      expect(() => normalizeNordWheelNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('posts the waybill as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'НФ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('1')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }) });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ code: unknown });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(number)).resolves.toMatchObject({ known: true });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }));
    await expect(adapter(environment(moved)).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
