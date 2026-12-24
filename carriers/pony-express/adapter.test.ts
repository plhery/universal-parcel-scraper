import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PONY_EXPRESS_LOOKUP, PONY_EXPRESS_MIRROR } from './adapter.js';
import { parsePonyExpress, ponyExpressQueries } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// Replies to two public samples, with the signer's name replaced, and to an invented number.
const DOMESTIC = '22-6769-0018', ABROAD = '653492170-0';
type Reply = { result: Record<string, false | Record<string, Record<string, string | null>>> };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const formsOf = (init: RequestInit | undefined) => new URLSearchParams(String(init?.body)).getAll('trace_ids[]');

describe('Pony Express numbers', () => {
  it('asks for a number as the waybill prints it, and for both layouts of ten bare digits', () => {
    expect(ponyExpressQueries(` ${DOMESTIC} `)).toEqual([DOMESTIC]);
    expect(ponyExpressQueries('2267690018')).toEqual([DOMESTIC, '226769001-8']);
    expect(ponyExpressQueries('22 6769 0018')).toEqual([DOMESTIC, '226769001-8']);
    expect(ponyExpressQueries(ABROAD)).toEqual([ABROAD]);
    expect(ponyExpressQueries('ru991231000001')).toEqual(['RU991231-000001']);
    expect(ponyExpressQueries('pn99000001')).toEqual(['PN99000001']);
    for (const other of ['', '12345', 'ABCDEFGHIJ', '22-6769-001!', '9'.repeat(31)]) {
      expect(() => ponyExpressQueries(other), other).toThrow('Pony Express waybill number');
    }
  });
});

describe('Pony Express tracking adapter', () => {
  it('posts the number to the Kazakh site’s lookup as its page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(JSON.stringify(fixture(`waybill-${DOMESTIC}`))));
    await expect(carrier(fetcher).track({ number: DOMESTIC })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(PONY_EXPRESS_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(formsOf(init)).toEqual([DOMESTIC]);
    expect(new URLSearchParams(String(init?.body)).get('captcha_code')).toBe('');
    expect(carrier(fetcher)).toMatchObject({ id: 'pony-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads a domestic waybill’s scans on the terminal’s wall clock, newest first', () => {
    const result = parsePonyExpress(fixture(`waybill-${DOMESTIC}`), [DOMESTIC]);
    const events = result.events!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Доставлен',
      last_update: null, last_update_local: '2018-02-08T13:20:00', expected_delivery: null });
    expect(events).toHaveLength(6);
    expect(events[0]).toEqual({ local_time: '2018-02-08T13:20:00', description: 'Доставлен', stage: 'delivered', stage_source: 'carrier_map' });
    expect(events.at(-1)).toEqual({ local_time: '2018-02-06T18:25:00', description: 'Отправление прибыло на сортировочный склад',
      original_description: 'Отправление прибыло на сортировочный склад (Санкт-Петербург)', location: 'Санкт-Петербург',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ signed_by: 'ИВАНОВ', receiver_address: 'Мурманск' });
    expect(viewerText(result)).not.toContain('ИВАНОВ');
    const outlet = JSON.parse(JSON.stringify(fixture(`waybill-${DOMESTIC}`)).replace('ИВАНОВ', 'Получено в Пример Экспресс (0000)')) as ReturnType<typeof fixture>;
    const left = parsePonyExpress(outlet, [DOMESTIC]);
    expect(left).toMatchObject({ current_stage: 'delivered', delivery_note: 'Получено в Пример Экспресс (0000)' });
    expect(left).not.toHaveProperty('signed_by');
  });

  it('reads a shipment from abroad through customs to its pickup point and delivery', () => {
    const result = parsePonyExpress(fixture(`waybill-${ABROAD}`), [ABROAD]);
    const events = result.events!;
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2020-09-24T17:06:00', signed_by: 'ИВАНОВ',
      receiver_address: 'Челябинск' });
    const stages = events.map((event) => event.stage);
    expect(stages.at(-1)).toBe('registered');
    expect(stages).toEqual(expect.arrayContaining(['customs', 'out_for_delivery', 'ready_for_pickup']));
    expect(events.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    // A notice from customer service names no place; the HTML link in the pickup notice is read as text.
    expect(events.find((event) => event.description?.startsWith('Ожидается прибытие'))).not.toHaveProperty('location');
    expect(events.find((event) => event.stage === 'ready_for_pickup')?.description)
      .toBe('Отправление готово к выдаче. Пункт выдачи Вы можете уточнить в онлайн-чате компании.');
  });

  it('gives the planned delivery day until the shipment is delivered', () => {
    const reply = fixture(`waybill-${ABROAD}`);
    const rows = reply.result[ABROAD] as Record<string, Record<string, string | null>>;
    delete rows['19:tariff'];
    const waiting = parsePonyExpress(reply, [ABROAD]);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: '2020-09-24' });
    expect(waiting).not.toHaveProperty('signed_by');
  });

  it('asks both layouts of ten bare digits and follows the one the tracker holds', async () => {
    const found = fixture(`waybill-${DOMESTIC}`);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(JSON.stringify({ result: { ...found.result, '226769001-8': false } })));
    await expect(carrier(fetcher).track({ number: '2267690018' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(formsOf(fetcher.mock.calls[0]![1])).toEqual([DOMESTIC, '226769001-8']);
    const both = { result: { [DOMESTIC]: found.result[DOMESTIC]!, '226769001-8': found.result[DOMESTIC]! } };
    expect(() => parsePonyExpress(both, [DOMESTIC, '226769001-8'])).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the tracker’s false for every form asked as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(JSON.stringify(fixture('not-found'))));
    await expect(carrier(fetcher).track({ number: '2267690019' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('does not read a reply for another number, a CAPTCHA, a bot check or an error page as not found', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: DOMESTIC }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => html(JSON.stringify({ result: { '22-6769-0019': false } })))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => html('{"use_captcha":true}'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<script src="https://servicepipe.tech/loaders/x.js"></script><js-challenge-loader>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<title>Ошибка</title>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html('', { status: 403 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('{}', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('{"result":{"22-6769-0018":{"tariff":{"EventDT":"31.02.2018","EventTM":"10:00","EventType":"Доставлен"}}}}')))
      .toMatchObject({ kind: 'schema' });
    expect(await answer(() => html('{"result":{"22-6769-0018":{"tariff":{"EventDT":null,"EventTM":null,"EventType":null}}}}')))
      .toMatchObject({ name: 'NoHistoryError' });
  });

  it('asks the Belarusian site once when the Kazakh one cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementation(async () => html(JSON.stringify(fixture(`waybill-${DOMESTIC}`))));
    await expect(carrier(fetcher).track({ number: DOMESTIC }, { budgetMs: 4000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([PONY_EXPRESS_LOOKUP, PONY_EXPRESS_MIRROR]);
  });

  it('stages every wording statuses.json records through the status map', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'pony-express', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });
});
