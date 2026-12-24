import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { carrierTrackingNumber } from '../../core/detection/normalize.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, EXPRESS_RU_BOX, EXPRESS_RU_PAGE, ExpressRuTracker, expressRuStatuses, normalizeExpressRuNumber, parseExpressRuBox,
  parseExpressRuStatuses } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const empty = fixture('box-empty.json');
const missing = fixture('not-found.json');
// The invented order the synthetic reply answers.
const NUMBER = 'Web-0100000001';
const WAYBILL = 'WEBN1000001';
const DELIVERY = 'Груз передан на доставку курьеру. Ожидайте получения';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const box = (statuses: unknown, trackingNumber: unknown = NUMBER) =>
  JSON.stringify({ status: 'ok', error: false, result: [{ trackingNumber, from: 'Москва', to: 'Казань', statuses }] });
const rows = (rows: unknown, number = WAYBILL) => JSON.stringify({ status: 'ok', error: false, result: { [number]: rows } });

describe('Express.Ru replies', () => {
  it('reads an order’s rows and its waybill’s, newest first, on their wall clocks', () => {
    const result = parseExpressRuBox(found, 'WEB0100000001')!;
    expect(result.events).toEqual([
      { local_time: '2026-11-12T09:23:48', description: DELIVERY, stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2026-11-10T10:05:12', description: 'Оформлена накладная', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: DELIVERY, last_update: null,
      last_update_local: '2026-11-12T09:23:48', expected_delivery: null });
    // Of the rows' notes only the courier's name is read, and the point of departure is not.
    expect(result).toMatchObject({ courier_name: 'Иванов Иван', receiver_address: 'Санкт-Петербург' });
    expect(JSON.stringify(result)).not.toMatch(/Курьер|Москва/);
    expect(viewerText(result)).not.toMatch(/Иванов|Санкт/);
  });

  it('reads the rows’ markup, dates and offsets, and leaves wordings it does not know without a stage', () => {
    const result = parseExpressRuBox(box([
      { title: '<b>Delivered</b>', details: '', date: '2026-11-13 18:00' },
      { title: 'Принят на склад', details: '', date: '12.11.2026' },
      { title: 'Shipment picked up', details: '', date: '2026-11-11T10:00:00+03:00' },
      { title: '', details: '', date: '' },
    ]), NUMBER)!;
    expect(result.events).toEqual([
      { local_time: '2026-11-13T18:00:00', description: 'Delivered', stage: 'delivered', stage_source: 'wording:language' },
      { local_time: '2026-11-12', description: 'Принят на склад' },
      { time: '2026-11-11T10:00:00+03:00', description: 'Shipment picked up', stage: 'accepted', stage_source: 'wording:language' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-11-13T18:00:00' });
    expect(parseExpressRuBox(box([{ title: 'Доставлено', date: '1.12.2026 9:05' }]), NUMBER)).toMatchObject({ status: 'unknown',
      last_status_text: 'Доставлено' });
  });

  it('reads the waybill service’s rows under the number asked, and its refusal as not found', () => {
    const result = parseExpressRuStatuses(rows([{ status: DELIVERY, note: 'Курьер: Иванов Иван', date: '14.03.2026 9:23:48' }]), WAYBILL);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', events: [{ local_time: '2026-03-14T09:23:48', description: DELIVERY }] });
    expect(result.courier_name).toBe('Иванов Иван');
    expect(viewerText(result)).not.toContain('Иванов');
    // A note without a name, and the courier of another step, name nobody.
    for (const [status, note] of [[DELIVERY, 'Груз передан на доставку'], [DELIVERY, 'Курьер: '], ['Shipment picked up', 'Курьер: Иванов Иван']]) {
      expect(parseExpressRuStatuses(rows([{ status, note, date: '14.03.2026' }]), WAYBILL)).not.toHaveProperty('courier_name');
    }
    expect(parseExpressRuStatuses(rows([{ status: 'Оформлена накладная', date: '14.03.2026' }], 'Web-0100000001'), 'WEB0100000001'))
      .toMatchObject({ current_stage: 'registered' });
    expect(() => parseExpressRuStatuses(missing, WAYBILL)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads an empty box as no answer, and other numbers and failures as inconclusive', () => {
    expect(parseExpressRuBox(empty, NUMBER)).toBeNull();
    expect(parseExpressRuBox(JSON.stringify({ status: 'ok', error: false, result: [] }), NUMBER)).toBeNull();
    for (const body of [box([{ title: DELIVERY, date: '1.12.2026' }], 'Web-0100000002'), JSON.stringify({ status: 'error', error: true, result: null })]) {
      expect(() => parseExpressRuBox(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const body of [rows([{ status: DELIVERY, date: '1.12.2026' }], 'WEBN1000002'), JSON.stringify({ status: 'ok', error: false, result: null }),
      JSON.stringify({ status: 'ok', error: false, result: {} }), JSON.stringify({ status: 'error', error: true, errors: { errors: ['Ошибка'] }, result: null }),
      JSON.stringify({ status: 'error', error: true, error_msg: 'Forbidden', data: [] , result: null })]) {
      expect(() => parseExpressRuStatuses(body, WAYBILL), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a shipment without rows as without history, and other replies as schema errors', () => {
    expect(() => parseExpressRuBox(box([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseExpressRuStatuses(rows([]), WAYBILL)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ status: 'ok', error: false, result: 'x' }), box('x'), box(['x']),
      box([{ title: DELIVERY, date: '31.02.2026' }]), box([{ title: DELIVERY, date: 'вчера' }]), box([{ title: DELIVERY, date: '2026-11-12 25:00' }])]) {
      expect(() => parseExpressRuBox(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const body of [rows('x'), rows(['x']), rows([{ status: DELIVERY, date: null }]), JSON.stringify({ status: 'ok', error: false, result: 5 })]) {
      expect(() => parseExpressRuStatuses(body, WAYBILL), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes orders as the page prints them and waybills as given', () => {
    expect(normalizeExpressRuNumber(' web-0100000001 ')).toBe(NUMBER);
    expect(normalizeExpressRuNumber(carrierTrackingNumber(NUMBER, 'express-ru'))).toBe(NUMBER);
    expect(normalizeExpressRuNumber('webn 1000001')).toBe(WAYBILL);
    expect(normalizeExpressRuNumber('AB-12345')).toBe('AB-12345');
    for (const other of ['', 'WEB', 'ABCDEFG', 'A1', `${NUMBER},${WAYBILL}`, '1'.repeat(41)]) {
      expect(() => normalizeExpressRuNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(carrierIdFromName('Express.Ru')).toBe('express-ru');
  });
});

describe('Express.Ru tracker', () => {
  const tracker = (box: () => Response, service?: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('referer')).toBe(EXPRESS_RU_PAGE);
      if (String(url) === EXPRESS_RU_BOX) {
        expect([init?.method, String(init?.body)]).toEqual(['POST', new URLSearchParams({ track_code: number, number, isForm: '1', lang: 'ru' }).toString()]);
        return box();
      }
      expect(String(url)).toBe(expressRuStatuses(number));
      if (!service) throw new Error('unexpected request');
      return service();
    });
    return { fetcher, tracker: new ExpressRuTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the box, then the waybill service when the box lists nothing', async () => {
    expect(expressRuStatuses(WAYBILL)).toBe(`https://www.express.ru/api/tracking?track_code=${WAYBILL}&key=Wtvp1UXNEYvN0TnpL9snK9q9bG1uRyYq&only_bill=on`);
    const first = tracker(json(found));
    await expect(first.tracker.fetch('WEB0100000001')).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(first.fetcher).toHaveBeenCalledTimes(1);
    await expect(tracker(json(empty), json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json(empty), json(rows([{ status: DELIVERY, date: '1.12.2026 9:05' }])), WAYBILL).tracker.fetch(WAYBILL))
      .resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    const { fetcher } = tracker(json(empty), json(missing), WAYBILL);
    await expect(adapter(environment(fetcher)).recognize!(WAYBILL)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and refused answers', async () => {
    await expect(tracker(json('<html><title>DDoS-Guard</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    const forbidden = JSON.stringify({ status: 'error', error: true, error_msg: 'Forbidden', data: [] });
    await expect(tracker(json(empty), json(forbidden, 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
