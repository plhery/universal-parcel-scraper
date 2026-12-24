import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseAtcExpressReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ATC Express', () => {
  it('reads the scans newest first at their wall clocks, once each, in Russian with their codes, without the goods', () => {
    const result = parseAtcExpressReply(found, ' atc2026030200001 ');
    expect(result.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage])).toEqual([
      ['2026-03-11T16:45:00', 'Москва', 'Выпущено таможней', 'RELEASED', 'in_transit'],
      ['2026-03-09T11:20:00', 'Москва', 'Таможенное оформление', 'CUSTOMS', 'customs'],
      ['2026-03-05T09:40:00', 'Гуанчжоу', 'Отправлен из Гуанчжоу', 'SENT', 'in_transit'],
      ['2026-03-02T14:05:00', 'Гуанчжоу', 'Принят на складе в Китае', 'ACCEPTED', undefined],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'Выпущено таможней', last_update: null, last_update_local: '2026-03-11T16:45:00', expected_delivery: null,
      sender_name: 'Example Shop', receiver_address: 'Москва, Примерная улица, 1', weight_kg: 0.5 });
    expect(viewerText(result)).not.toMatch(/Москва, Примерная улица, 1/);
    const kept = JSON.stringify(result);
    for (const dropped of ['Образцы', 'example.com', 'tie_order']) expect(kept).not.toContain(dropped);
    const bare = parseAtcExpressReply(withReply({ marketplace: '', address: null, goods: { weight: 0 } }), 'ATC2026030200001');
    for (const field of ['sender_name', 'receiver_address', 'weight_kg']) expect(bare).not.toHaveProperty(field);
    expect(parseAtcExpressReply(found, 'ATC-0000001').events).toHaveLength(4);
  });

  it('takes a delivery or a customs hold from the order status, and reads the English wording or the code when it is alone', () => {
    expect(parseAtcExpressReply(withReply({ status: 'ARCHIVE' }), 'ATC2026030200001')).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(parseAtcExpressReply(withReply({ status: 'NEED_PAYMENT' }), 'ATC2026030200001')).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
    const english = parseAtcExpressReply(withReply({ routes: [{ routeId: 9, routeTime: '2026-03-14T10:32:05+03:00', status: 'DELIVERED', message: { eng: 'Delivered' } },
      { routeId: 8, routeTime: '2026-03-13T08:00:00Z', status: 'IN_WAY' }] }), 'ATC2026030200001');
    expect(english.events!.map(({ time, description, provider_code }) => [time, description, provider_code])).toEqual([
      ['2026-03-14T07:32:05.000Z', 'Delivered', 'DELIVERED'], ['2026-03-13T08:00:00.000Z', 'IN_WAY', undefined]]);
    expect(english).toMatchObject({ status: 'delivered', last_update: '2026-03-14T07:32:05.000Z' });
    expect(english.events![0]).not.toHaveProperty('location');
  });

  it('reads the NOT_FOUND reply as not found, an order without scans as no history, and another order as inconclusive', () => {
    expect(() => parseAtcExpressReply(missing, 'ZZ99000000000017')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAtcExpressReply(withReply({ routes: [] }), 'ATC2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAtcExpressReply(withReply({ routes: null }), 'ATC2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAtcExpressReply(found, 'ATC2026030200002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withReply({ routes: {} }), withReply({ routes: ['x'] }),
      withReply({ routes: [{ routeTime: '14.03.2026 10:32', message: { rus: 'Доставлен' } }] }),
      withReply({ routes: [{ routeTime: '2026-02-30T10:32:00', message: { rus: 'Доставлен' } }] })]) {
      expect(() => parseAtcExpressReply(body, 'ATC2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the search page does, and tells refusals and moved services apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz99 0000 0000 0017' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ99000000000017')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl('ZZ99000000000017'));
    expect(String(url)).toBe('https://atc.express/api/tracking/find/ZZ99000000000017');
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('ATC2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['ATC2026/0302', 'ABCDEFGH', 'AT1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const respond = (body: string, status: number) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }))));
    await expect(respond('', 429).track({ number: 'ATC2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(respond(JSON.stringify({ messages: ['Доступ запрещен'] }), 403).track({ number: 'ATC2026030200001' })).rejects.toMatchObject({ kind: 'indeterminate' });
    for (const [body, status] of [['<html>Not Found</html>', 404], ['', 401], ['', 302]] as const) {
      await expect(respond(body, status).track({ number: 'ATC2026030200001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
