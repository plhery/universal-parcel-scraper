import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { relayedWordingStage } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, IsraelPostTracker, ISRAEL_POST_ENDPOINT } from './adapter.js';
import { parseIsraelPost } from './parser.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'ZZ000000014IL';
const fixture = readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8');
const payload = () => JSON.parse(fixture) as { ItemCode: unknown; Maslul: Record<string, unknown>[] };
const reply = (body = fixture, status = 200) => new Response(body, { status });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0', env: {}, trawl: null, browserExecutablePath: null });

describe('Israel Post guest tracking', () => {
  it('reads the whole identifier through the guest route using the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply());
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await new IsraelPostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(NUMBER, { budgetMs: 2000.5 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(ISRAEL_POST_ENDPOINT + NUMBER);
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Ocp-Apim-Subscription-Key': expect.any(String),
    } });
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    expect(new Headers(init.headers).has('Cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'israel-post', step: 'direct', outcome: 'ok' }));
  });

  it('preserves days and same-day order, deduplicates scans and leaves foreign history open', () => {
    const result = parseIsraelPost(payload(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null,
      last_update_local: '2026-03-12', history_truncated: true });
    expect(result.events!.map(e => [e.local_time, e.provider_code, e.stage])).toEqual([
      ['2026-03-12', '5', 'delivered'], ['2026-03-12', '3', 'in_transit'], ['2026-03-10', '23', 'accepted'],
    ]);
    expect(result.events!.every(e => e.time === undefined)).toBe(true);
    expect(result.receiver_address).toBe('SYNTHETIC ADDRESS');
    expect(result).toMatchObject({ sender_name: 'SYNTHETIC SENDER', service_name: 'שירות לדוגמה' });
    expect(JSON.stringify(result)).not.toMatch(/payment|SenderName|DeliveryAddress/);
    expect(result.delivered_at).toBeUndefined();
  });

  it('requires whole identity and valid dated scans, including when the history is empty', () => {
    for (const item of [null, [], {}, { ...payload(), ItemCode: NUMBER + 'EXTRA' }, { ...payload(), ItemCode: 123 },
      { ...payload(), Maslul: null }, { ...payload(), Maslul: Array(501).fill(payload().Maslul[0]) }]) {
      expect(() => parseIsraelPost(item, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const Maslul of [[], payload().Maslul]) {
      expect(() => parseIsraelPost({ ItemCode: 'ZZ000000028IL', Maslul }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const patch of [{ StatusDate: '31/02/2026' }, { StatusDate: '12/03/2026 10:00' }, { CategoryCode: {} }, { Status: {} }, { Status: '' }]) {
      const data = payload(); Object.assign(data.Maslul[0]!, patch);
      expect(() => parseIsraelPost(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps the echoed empty shell inconclusive in tracking, as the service showing nothing, and unknown to recognition', async () => {
    const empty = JSON.stringify({ ...payload(), Maslul: [], CategoryCode: 9, CategoryName: 'מיועד להישלח אליך' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(empty));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes only actual history and keeps unknown categories unmapped', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply());
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-12T00:00:00', finished: true });
    const data = payload(); data.Maslul[0]!.CategoryCode = 999;
    const result = parseIsraelPost(data, NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.current_stage).toBeUndefined();
    expect(result.events![0]!.stage).toBeUndefined();
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code ?? null, entry.code ? entry.wording : normalizeStatusWording(entry.wording))).toBe(entry.stage);
  });

  it('reads its inspection notices and its release with taxes to pay as a provider relays them, without their category', () => {
    for (const [wording, stage] of [
      ['At the end of the inspection we will update you on the progress of your shipment', 'customs'],
      ['The shipment is being inspected as part of a routine procedure. We will update you with the progress of the test and its completion', 'customs'],
      ['פריט ההותר ע"י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען', 'in_transit'],
    ] as const) expect(relayedWordingStage('israel-post', wording), wording).toBe(stage);
  });

  it('reads the information received about a parcel to be sent as registered', () => {
    const data = payload();
    data.Maslul[0] = { CategoryCode: 1, StatusDate: '14/03/2026', Status: 'התקבל מידע על חבילה המיועדת להישלח' };
    expect(parseIsraelPost(data, NUMBER)).toMatchObject({ current_stage: 'registered', current_stage_source: 'carrier_map' });
  });

  it('reads the postmen passing the parcel on to the addressee as its round, and the same words in sorting as transit', () => {
    const data = payload();
    data.Maslul[0] = { CategoryCode: 8, StatusDate: '14/03/2026', Status: 'מחלקת דוורים לדוגמה, עיר לדוגמה - בתהליך העברה לנמען' };
    expect(parseIsraelPost(data, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    data.Maslul[0].CategoryCode = 3;
    expect(parseIsraelPost(data, NUMBER)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('keeps an intended return nonterminal', () => {
    const data = payload();
    data.Maslul[0] = { CategoryCode: 6, StatusDate: '14/03/2026', Status: 'לא נדרש בידי הנמען ויוחזר לשולח' };
    expect(parseIsraelPost(data, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('gives the office and town of a row as its place, without an empty one, and reads the delivering courier\'s categories', () => {
    const data = payload();
    data.Maslul = [
      { CategoryCode: 35, StatusDate: '16/03/2026', Status: ', - הפריט נמסר' },
      { CategoryCode: 33, StatusDate: '16/03/2026', Status: ', - הפריט יצא לחלוקה ' },
      { CategoryCode: 34, StatusDate: '15/03/2026', Status: ', - כתובת הפריט שגויה מנסים לאתר את כתובת הנמען' },
      { CategoryCode: 33, StatusDate: '14/03/2026', Status: ', - הפריט בתהליך בדיקת מכס והרשויות   ' },
      { CategoryCode: 33, StatusDate: '14/03/2026', Status: ', - שלב שעוד לא ראינו' },
      { CategoryCode: 32, StatusDate: '13/03/2026', Status: 'SYNTHETIC-TOWN, - הפריט נשלח .' },
      { CategoryCode: 31, StatusDate: '13/03/2026', Status: ', SYNTHETIC-TOWN - שלב שעוד לא ראינו' },
      { CategoryCode: 3, StatusDate: '12/03/2026', Status: 'סניף לדוגמה, עיר לדוגמה - בתהליך העברה לנמען' },
    ];
    const result = parseIsraelPost(data, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'הפריט נמסר' });
    expect(result.events!.map(e => [e.location, e.description])).toEqual(expect.arrayContaining([
      ['SYNTHETIC-TOWN', 'הפריט נשלח .'], ['SYNTHETIC-TOWN', 'שלב שעוד לא ראינו'], ['סניף לדוגמה, עיר לדוגמה', 'בתהליך העברה לנמען'], [undefined, 'הפריט נמסר'],
    ]));
    expect(result.events!.map(e => [e.provider_code, e.description, e.stage])).toEqual([
      ['35', 'הפריט נמסר', 'delivered'],
      ['33', 'הפריט יצא לחלוקה', 'out_for_delivery'],
      ['34', 'כתובת הפריט שגויה מנסים לאתר את כתובת הנמען', 'failed_attempt'],
      ['33', 'הפריט בתהליך בדיקת מכס והרשויות', 'customs'],
      ['33', 'שלב שעוד לא ראינו', 'in_transit'],
      ['32', 'הפריט נשלח .', 'in_transit'],
      ['31', 'שלב שעוד לא ראינו', undefined],
      ['3', 'בתהליך העברה לנמען', 'in_transit'],
    ]);
    // Rows stored before the empty parts were dropped read the same.
    expect(statusMap.stage('33', ', - הפריט יצא לחלוקה')).toBe('out_for_delivery');
    expect(statusMap.stage('32', 'SYNTHETIC-TOWN, - הפריט נשלח .')).toBe('in_transit');
    // Back from the authorities' checks, with the space the tracker writes before its comma.
    expect(statusMap.stage('31', 'SYNTHETIC-TOWN - הפריט חזר מבדיקות הרשויות , מעובר להמשך טיפול')).toBe('in_transit');
  });

  it('names the office an item waits at or was collected from', () => {
    const row = (CategoryCode: number, day: string, Status: string) => ({ CategoryCode, StatusDate: `${day}/03/2026`, Status });
    const read = (...Maslul: Record<string, unknown>[]) => parseIsraelPost({ ...payload(), Maslul }, NUMBER);
    const waits = row(4, '14', 'סניף לדוגמה (מרכז לדוגמה) , עיר לדוגמה - הגיע ליחידה לשם מסירתו לנמען');
    const collected = row(5, '15', 'סניף לדוגמה (מרכז לדוגמה) , עיר לדוגמה - נמסר ליעדו');
    const point = 'סניף לדוגמה (מרכז לדוגמה)\nעיר לדוגמה';
    expect(read(waits)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
    expect(read(collected, waits)).toMatchObject({ current_stage: 'delivered', pickup_point: point });
    // Given out by another office than the one it was waiting at, or by a row without a place.
    expect(read(row(5, '15', 'סניף אחר, עיר לדוגמה - נמסר ליעדו'), waits)).not.toHaveProperty('pickup_point');
    expect(read(row(5, '15', ', - נמסר ליעדו'), waits)).toMatchObject({ current_stage: 'delivered', pickup_point: point });
    // Sent out again and brought to the door, on its way back, or at an office without its town.
    expect(read(collected, row(33, '15', ', - הפריט יצא לחלוקה'), waits)).not.toHaveProperty('pickup_point');
    expect(read(row(6, '20', 'סניף לדוגמה, עיר לדוגמה - לא נמסר ויוחזר לשולח'), waits)).not.toHaveProperty('pickup_point');
    expect(read(row(4, '14', 'סניף לדוגמה, - ממתין לאיסוף שלך'))).not.toHaveProperty('pickup_point');
  });

  it('lets a row stored with its office and town in its words keep its row', () => {
    const scan = (description: string, location = '') => ({ stage: 'in_transit', description, location, providerCode: '3' });
    const { matches } = sameInstantIdentityPolicy;
    expect(matches!(scan('בתהליך העברה לנמען', 'סניף לדוגמה, עיר לדוגמה'), scan('סניף לדוגמה, עיר לדוגמה - בתהליך העברה לנמען'))).toBe(true);
    expect(matches!(scan('בתהליך העברה לנמען', 'עיר לדוגמה'), scan('סניף לדוגמה, עיר לדוגמה - בתהליך העברה לנמען'))).toBe(false);
    expect(matches!(scan('בתהליך העברה לנמען'), scan('עיר לדוגמה - בתהליך העברה לנמען'))).toBe(false);
  });

  it('accepts imported S10 items, domestic courier identifiers and other thirteen-character items without widening detection', async () => {
    for (const number of ['ZZ000000014DE', '00000000001IL', '00000000001RG', 'ZZ0000000000Z']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture.replaceAll(NUMBER, number)));
      await expect(carrier(fetcher).track({ number })).resolves.toMatchObject({ status: 'delivered' });
      expect(fetcher.mock.calls[0]![0]).toBe(ISRAEL_POST_ENDPOINT + number);
    }
    for (const number of ['00000000001RG', 'ZZ0000000000Z']) {
      expect(recognitionCandidates(number).some(c => c.carrier === 'israel-post')).toBe(false);
    }
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZZ000000015IL', '12345678', '0000000000001', 'ZZZZZZZZZZZZZ', 'ZZ0000000000ZZ', 'ABC']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(recognitionCandidates(NUMBER).some(c => c.carrier === 'israel-post')).toBe(true);
  });

  it('names Israel Post with low confidence for R, a letter, ten digits and a letter, and only that layout', () => {
    expect(detectCarrierMatch('RU9999999990Z')).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['israel-post'], preferred: [] });
    expect(detectCarrierMatch('RE9999999990M').candidates).toEqual(['israel-post']);
    expect(detectCarrierMatch('RS9999999990Y').candidates).toEqual(['aliexpress', 'israel-post']);
    for (const number of ['RU9999999990Z', 'RE9999999990M']) {
      for (const countryHint of [undefined, 'IL']) expect(recognitionCandidates(number, { countryHint }).find(c => c.carrier === 'israel-post')).toMatchObject({ carrier: 'israel-post' });
    }
    for (const near of ['RU999999990Z', 'RU99999999990Z', 'RU9999999990ZZ', 'TU9999999990Z', 'RU99999999901']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('israel-post');
    }
  });

  it.each([[302, 'transport'], [401, 'challenge'], [403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [500, 'indeterminate']] as const)(
    'keeps HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply('{}', status));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('distinguishes block pages from broken JSON and retries only network failures', async () => {
    for (const [body, kind] of [['<title>Access Denied</title>', 'challenge'], ['broken', 'schema'], ['{}', 'schema']]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(body));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply());
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
