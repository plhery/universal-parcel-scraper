import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeRikaNumber, parseRikaReply, RIKA_API, rikaRequest, RikaTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.xml');
const missing = fixture('not-found.xml');
const NUMBER = '4719305528163';
const xml = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/xml; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (order: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<tracking>${order}</tracking>`;
const order = (inner: string, orderno = NUMBER) => reply(`<order orderno="${orderno}">${inner}</order>`);
const status = (code: string, title: string, time: string, store = 'Офис в Астане') =>
  `<status eventstore="${store}" eventtime="${time}" createtimegmt="2026-03-02 05:20:31" message="" title="${title}">${code}</status>`;

describe('RIKA Express-Mail replies', () => {
  it('reads the history newest first on the branches’ wall clocks, staged by the order’s current status', () => {
    const result = parseRikaReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location, provider_code, stage]))
      .toEqual([
        ['2026-03-04T15:40:00', 'Доставлен', 'Филиал в Алматы', 'COMPLETE', 'delivered'],
        ['2026-03-04T15:40:00', 'Доставлен (предварительно)', 'Филиал в Алматы', 'COURIERDELIVERED', 'delivered'],
        ['2026-03-04T09:17:00', 'Выдан курьеру на доставку', 'Филиал в Алматы', 'DELIVERY', 'out_for_delivery'],
        ['2026-03-04T07:41:00', 'Получен складом', 'Филиал в Алматы', 'ACCEPTED', 'in_transit'],
        ['2026-03-02T19:53:00', 'Отправлено со склада', 'Офис в Астане', 'DEPARTURE', 'in_transit'],
        ['2026-03-02T17:38:00', 'Планируется отправка', 'Офис в Астане', 'DEPARTURING', 'in_transit'],
        ['2026-03-02T10:20:00', 'Новый', 'Офис в Астане', 'NEW', 'registered'],
      ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Доставлен', last_update: null, last_update_local: '2026-03-04T15:40:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ courier_name: 'Example Courier', courier_phone: '+77000000000', signed_by: 'Example Recipient',
      receiver_address: '050000 Алматы', weight_kg: 1.2 });
    expect(viewerText(result)).not.toMatch(/Example|\+7700|050000/);
  });

  it('names the courier only once the parcel is on its round, and gives the recipient’s instruction', () => {
    const people = '<courier><name>Example Courier</name><phone>+77000000000</phone></courier><instruction>Example instruction</instruction><deliveredto>Example Recipient</deliveredto>';
    const collected = parseRikaReply(order(`${people}${status('ACCEPTED', 'Получен складом', '2026-03-02 17:38')}`), NUMBER);
    expect(collected.delivery_note).toBe('Example instruction');
    for (const field of ['courier_name', 'courier_phone', 'signed_by', 'receiver_address', 'weight_kg']) expect(collected).not.toHaveProperty(field);
    expect(parseRikaReply(order(`${people}${status('DELIVERY', 'Выдан курьеру на доставку', '2026-03-04 09:17')}`), NUMBER))
      .toMatchObject({ courier_name: 'Example Courier', courier_phone: '+77000000000' });
  });

  it('reads the current status as the one scan without a history, with the receiver’s planned day', () => {
    const body = order(`<receiver><date>2026-03-05</date></receiver>${status('DEPARTURING', 'Планируется отправка', '2026-03-02 17:38')}`);
    expect(parseRikaReply(body, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-03-05',
      last_status_text: 'Планируется отправка', last_update_local: '2026-03-02T17:38:00', events: [{ provider_code: 'DEPARTURING' }] });
  });

  it('keeps the newest staged scan’s stage when the current status moves nothing', () => {
    const body = order(`${status('DATECHANGE', 'Перенос даты доставки', '2026-03-04 12:00')}<statushistory>${
      status('DELIVERY', 'Выдан курьеру на доставку', '2026-03-04 09:17')}${status('DATECHANGE', 'Перенос даты доставки', '2026-03-04 12:00')}</statushistory>`);
    const result = parseRikaReply(body, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Перенос даты доставки' });
    expect(result.events![0]!.stage).toBeUndefined();
  });

  it('reads an empty answer as not found, errors, other orders and several orders as inconclusive', () => {
    expect(() => parseRikaReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const scan = status('NEW', 'Новый', '2026-03-02 10:20');
    for (const body of ['<request><error error="1" errormsg="authorization error"></error></request>', reply('<error>column:1 line:1</error>'),
      order(scan, '4719305528164'), reply(`<order orderno="${NUMBER}">${scan}</order><order orderno="${NUMBER}">${scan}</order>`)]) {
      expect(() => parseRikaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('binds the order by its number, barcode or waybill', () => {
    const scan = status('NEW', 'Новый', '2026-03-02 10:20');
    expect(parseRikaReply(order(`<barcode>RK-77</barcode>${scan}`, 'A1'), 'rk-77')).toMatchObject({ current_stage: 'registered' });
    expect(parseRikaReply(order(`<AWB>${NUMBER}</AWB>${scan}`, 'A1'), NUMBER)).toMatchObject({ current_stage: 'registered' });
  });

  it('reads an order without dated scans as without history, and other replies as schema errors', () => {
    expect(() => parseRikaReply(order('<status eventtime="" title="Ожидает синхронизации">AWAITING_SYNC</status>'), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html><body>Ошибка</body></html>', '{}', '', reply('<foo/>'), reply(`<order>${status('NEW', 'Новый', '2026-03-02 10:20')}</order>`),
      order(status('NEW', 'Новый', 'вчера')), order(status('NEW', 'Новый', '2026-02-30 10:20')), order(status('new code', 'Новый', '2026-03-02 10:20'))]) {
      expect(() => parseRikaReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 4 to 40 letters, digits and hyphens with a digit, keeping their case', () => {
    expect(normalizeRikaNumber(` ${NUMBER.slice(0, 6)} ${NUMBER.slice(6)} `)).toBe(NUMBER);
    expect(normalizeRikaNumber('ab-123')).toBe('ab-123');
    for (const other of ['123', 'RIKA-ORDER', `${NUMBER},${NUMBER}`, '1'.repeat(41), '1234<5']) {
      expect(() => normalizeRikaNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['RIKA Express-Mail', 'RIKA LLP', 'Экспресс-почта РИКА']) expect(carrierIdFromName(name), name).toBe('rika-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('rika-express');
  });
});

describe('RIKA Express-Mail tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, init?.body, new Headers(init?.headers).get('content-type')])
        .toEqual([RIKA_API, 'POST', rikaRequest(NUMBER), 'text/xml; charset=utf-8']);
      return answer();
    });
    return { fetcher, tracker: new RikaTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('sends MeaSoft’s tracking request for RIKA’s tenant and reads its answers', async () => {
    expect(rikaRequest(NUMBER)).toBe(`<?xml version="1.0" encoding="UTF-8"?><tracking><extra>350</extra><orderno>${NUMBER}</orderno></tracking>`);
    await expect(tracker(xml(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(xml(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(xml(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(xml('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(xml('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(xml('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
