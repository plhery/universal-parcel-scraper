import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, AIR_INDIA } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

// A made-up Air India waybill whose serial passes the check digit, which the portal answers with nothing.
const WAYBILL = '09899999992';
const token = 'guest.session.token';
const login = JSON.stringify({ data: { loginAsAnonymousUser: { security: { id_token: token, exp: 1 } } } });
const empty = JSON.stringify({ data: { GetShipmentsByAwbs: [] } });
const none = JSON.stringify({ data: { GetShipmentActivityByAwb: { items: [] } } });
const fixture = (name: string) => readFileSync(new URL(`./fixtures/split-${name}.json`, import.meta.url), 'utf8');
const portal = (summary: string, activity: string) => vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
  const body = String(init?.body);
  return new Response(body.includes('loginAsAnonymousUser') ? login : body.includes('GetShipmentsByAwbs(') ? summary : activity);
});
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it('takes the airline’s names, and is suggested for its prefix alone', () => {
  for (const name of ['Air India Cargo', 'Air India', 'Air Vistara Cargo', 'Vistara', '印度快运航空', '塔拉航空']) expect(carrierIdFromName(name), name).toBe('air-india-cargo');
  expect(detectCarrierMatch(WAYBILL)).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['air-india-cargo']) });
  expect(detectCarrierMatch('60399999992').candidates ?? []).not.toContain('air-india-cargo');
  expect(AIR_INDIA).toMatchObject({ prefix: '098', origin: 'https://aicargoportal.airindia.com' });
});

it('reads goods that flew in two parts until the consignee is told of the last, and knows their waybill', async () => {
  const split = tracker(portal(fixture('summary'), fixture('activity')));
  const result = await split.track({ number: numbers.records[0]!.number });
  expect(result).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Consignee notified for IX0124', last_update_local: '2026-11-03T18:50:20' });
  expect(result.events!.slice(0, 3).map((event) => [event.provider_code, event.location, event.stage])).toEqual([
    ['NFD', 'DEL', 'ready_for_pickup'], ['RCF', 'DEL', 'in_transit'], ['ARR', 'DEL', 'in_transit'],
  ]);
  expect(result.events!.at(-1)).toMatchObject({ description: 'Booked for IX0124', location: 'AUH', stage: 'registered' });
  expect(dateLocalClocks('air-india-cargo', result).events!.find((event) => event.provider_code === 'RCS')).toMatchObject({ time: '2026-10-27T01:10:43+04:00' });
  await expect(split.recognize!(numbers.records[0]!.number.replace('-', ''))).resolves.toMatchObject({ known: true });
  await expect(tracker(portal(empty, none)).recognize!(WAYBILL)).resolves.toMatchObject({ known: false });
  await expect(split.recognize!('60399999992')).resolves.toMatchObject({ known: false });
});

it('opens a guest session on Air India’s portal and reads an empty answer for the whole waybill as not found', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(login))
    .mockImplementation(async (_url, init) => new Response(String(init?.body).includes('GetShipmentsByAwbs(') ? empty : none));
  await expect(tracker(fetcher).track({ number: '098-9999 9992' })).rejects.toMatchObject({ kind: 'not_found' });
  expect(fetcher).toHaveBeenCalledTimes(3);
  const [url, signIn] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe('https://aicargoportal.airindia.com/portalgateway/graphql');
  expect(new Headers(signIn?.headers).get('Origin')).toBe('https://aicargoportal.airindia.com');
  for (const [, request] of fetcher.mock.calls.slice(1)) {
    expect(new Headers(request?.headers).get('Authorization')).toBe(`Bearer ${token}`);
    expect(String(request?.body)).toContain(WAYBILL);
  }
});

it('sends nothing for another airline’s prefix or a failed check digit', async () => {
  const fetcher = vi.fn<typeof fetch>();
  for (const number of ['603-99999992', '098-99999993']) {
    await expect(tracker(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
