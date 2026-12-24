import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FORM, LOOKUP } from './adapter.js';
import { parseVestovoyReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withTrace = (trace: unknown) => JSON.stringify({ ...reply, order: { ...reply.order, trace } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const formPage = () => new Response('<form id="form_order"></form>', { status: 200, headers: [
  ['Set-Cookie', 'laravel_session=SYNTHETICSESSION; path=/; httponly'], ['Set-Cookie', 'PHPSESSID=synthetic0session; path=/'], // gitleaks:allow
  ['Set-Cookie', 'tracker_hint=1; path=/']] });
const lookupWith = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  (String(url) === FORM ? formPage() : new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } })));

describe('Vestovoy', () => {
  it('reads the history newest first at its wall clocks, once each, without the notes', () => {
    const result = parseVestovoyReply(found, ' tst  0000000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T12:47:00', 'Таможенное оформление', 'customs'],
      ['2026-03-14T08:05:00', 'Передан курьеру', undefined],
      ['2026-03-13T18:40:00', 'Отправлено с склада', 'in_transit'],
      ['2026-03-10T09:15:00', 'Заказ принят от магазина', undefined],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Таможенное оформление',
      last_update: null, last_update_local: '2026-03-14T12:47:00', expected_delivery: null });
    const kept = JSON.stringify(result);
    for (const dropped of ['Тестовый курьер', '+7 900', 'Склад Москва', 'TST']) expect(kept).not.toContain(dropped);
  });

  it('names the recipient and the address of the summary rows', () => {
    const withRows = (rows: unknown) => parseVestovoyReply(JSON.stringify({ ...reply, order: { ...reply.order, rows } }), 'TST 0000000001');
    const result = parseVestovoyReply(found, 'TST 0000000001');
    expect(result).toMatchObject({ receiver_name: 'Тестовый получатель', receiver_address: 'Москва, Примерная улица, 1' });
    for (const value of ['Тестовый получатель', 'Примерная']) expect(viewerText(result), value).not.toContain(value);
    for (const rows of [null, [], {}, { Получатель: '', 'Адрес доставки': null }]) {
      for (const field of ['receiver_name', 'receiver_address']) expect(withRows(rows)).not.toHaveProperty(field);
    }
  });

  it('reads ISO times, with an offset as an instant', () => {
    const iso = parseVestovoyReply(withTrace([['2026-03-14T12:47:00+03:00', '4', 'Таможенное оформление', ''], ['2026-03-13 18:40:00', '2', 'Отправлено с склада']]), 'TST 0000000001');
    expect(iso.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-03-14T09:47:00.000Z', '2026-03-13T18:40:00']);
  });

  it('reads the flag alone as not found, an order without history as no history, and another refusal as inconclusive', () => {
    expect(() => parseVestovoyReply(missing, 'ZZZ 9900000000017')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseVestovoyReply(withTrace([]), 'TST 0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseVestovoyReply(withTrace([['14.03.2026 12:47', '4', '', '']]), 'TST 0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseVestovoyReply(JSON.stringify({ success: false, message: 'Слишком много запросов' }), 'TST 0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ order: {} }), JSON.stringify({ success: true }), withTrace({}), withTrace(['x']),
      withTrace([['вчера', '1', 'Передан курьеру']]), withTrace([['30.02.2026 10:32', '1', 'Передан курьеру']])]) {
      expect(() => parseVestovoyReply(body, 'TST 0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the form session and posts the code as the form does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = lookupWith(missing);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' zzz  9900000000017 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZZ 9900000000017')).resolves.toEqual({ known: false });
    const [formUrl] = fetcher.mock.calls[0]!;
    const [url, init] = fetcher.mock.calls[1]!;
    expect([String(formUrl), String(url)]).toEqual([FORM, LOOKUP]);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ cypher: 'ZZZ 9900000000017' });
    expect(new Headers(init!.headers).get('cookie')).toBe('laravel_session=SYNTHETICSESSION; PHPSESSID=synthetic0session'); // gitleaks:allow
    await expect(adapter(environment(lookupWith(found))).recognize!('TST 0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TST;0000000001', 'ABCDEFGH', 'T1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(adapter(environment(lookupWith('', 429))).track({ number: 'TST 0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [404, 419, 302]) {
      await expect(adapter(environment(lookupWith('', status))).track({ number: 'TST 0000000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
    const formGone = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(formGone)).track({ number: 'TST 0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
