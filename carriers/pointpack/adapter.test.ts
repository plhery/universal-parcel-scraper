import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { isUnknownNumberReply, parsePointpackReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const scans: Record<string, unknown>[] = JSON.parse(found);
const UNKNOWN = 'PX9999999901';
const NUMBER = 'PX0000000001';
const json = (value: unknown) => JSON.stringify(value);
const reply = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(status === 204 ? null : body, { status, headers });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const routeAnswer = (allow: string | null, status = 200) => reply('', status, allow ? { Allow: allow } : {});

describe('Pointpack', () => {
  it('reads the scans newest first in the words the page gives their codes, once each, with who took the parcel', () => {
    const result = parsePointpackReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ time, description, provider_code, location, stage }) => [time, provider_code, description, location, stage])).toEqual([
      ['2026-03-04T11:47:30.000Z', 'DOR', 'Przesyłka doręczona do odbiorcy', 'Przykładowo', 'delivered'],
      ['2026-03-04T06:12:00.000Z', 'LK', 'Przesyłka przekazana kurierowi do doręczenia', 'Przykładowo', 'out_for_delivery'],
      ['2026-03-03T21:30:00.000Z', 'SORT', 'Przesyłka jest obsługiwana w centrum sortowania', 'Sortownia Przykładowo', 'in_transit'],
      ['2026-03-03T08:05:00.000Z', 'DWP', 'Przesyłka przyjęta w terminalu nadawczym DHL', 'Przykładowo', 'accepted'],
      ['2026-03-02T15:41:12.000Z', 'READY_FOR_DISPATCH', 'Przesyłka gotowa do wydania kurierowi',
        'Punkt Pointpack, ul. Przykładowa 1, 00-001 Przykładowo', 'accepted'],
      ['2026-03-02T09:14:05.000Z', 'FOR_ADMISSION_FROM_CUSTOMER', 'Przesyłka gotowa do przyjęcia od klienta', undefined, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Przesyłka doręczona do odbiorcy', last_update: '2026-03-04T11:47:30.000Z', expected_delivery: null });
    expect(result.signed_by).toBe('Jan Przykładowy');
    expect(viewerText(result)).not.toContain('Jan Przykładowy');
    expect(JSON.stringify(result)).not.toMatch(/Odebrał|godziny|TT_NEW_STATUS/);
    expect(result.events!.every((event) => Object.keys(event).every((key) => ['time', 'description', 'provider_code', 'location', 'stage',
      'stage_source'].includes(key)))).toBe(true);
  });

  it('reads the hours a round promises on its own day, until something follows the round', () => {
    const round = scans.filter((scan) => scan.state !== 'DOR');
    expect(parsePointpackReply(json(round), NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-04 10:00–14:00' });
    const notice = { date: '2026-03-04T08:00:00.000+00:00', operator: 'DHL', state: 'PNPT', place: null, notes: null };
    expect(parsePointpackReply(json([...round, notice]), NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: null });
    const noted = (notes: string) => parsePointpackReply(json([{ ...scans.find((scan) => scan.state === 'LK'), notes }]), NUMBER).expected_delivery;
    expect(noted('Przewidywane godziny doręczenia: 9:00-12:00.')).toBe('2026-03-04 09:00–12:00');
    for (const notes of ['Przewidywane godziny doręczenia: 14:00-10:00', 'Przewidywane godziny doręczenia: 05:00-07:00', 'Zadzwonić']) expect(noted(notes), notes).toBeNull();
  });

  it('keeps the stage under a notice that moves nothing, and a time without an offset as a wall clock', () => {
    const result = parsePointpackReply(json([
      { date: '2026-03-04 08:00:00', operator: 'DHL', state: 'PNPT', place: null, notes: null },
      { date: Date.UTC(2026, 2, 3, 6, 12), operator: 'DHL', state: 'LK', place: '', notes: null },
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: null,
      last_update_local: '2026-03-04T08:00:00', last_status_text: 'Decyzja Odbiorcy - nowa data doręczenia przesyłki' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result.events![1]).toMatchObject({ time: '2026-03-03T06:12:00.000Z', stage: 'out_for_delivery' });
    expect(result.events![1]).not.toHaveProperty('location');
  });

  it('reads a parcel as returned once its sender has it, not on the way back', () => {
    const result = parsePointpackReply(json([
      { date: '2026-03-06 08:00:00', operator: 'PP', state: 'RETURNED_TO_SENDER', place: null, notes: null },
      { date: '2026-03-05 08:00:00', operator: 'PP', state: 'RETURNED_TO_POINTPACK', place: null, notes: null },
      { date: '2026-03-04 08:00:00', operator: 'PP', state: 'P_ZZPZ', place: null, notes: null },
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events!.map(({ stage, return_state }) => [stage, return_state])).toEqual([
      ['returned', undefined], ['exception', 'under_way'], ['exception', undefined]]);
  });

  it('stages every code the page words, or says why it moves nothing', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, '') ?? statusMap.gaps.find((gap) => gap.code === entry.code)?.note, entry.code).toBeTruthy();
    }
  });

  it('reads only the route\'s 404 for the whole number as an unknown number, a list without known scans as no history, and refuses others', () => {
    expect(isUnknownNumberReply(missing, UNKNOWN)).toBe(true);
    expect(isUnknownNumberReply(missing, 'PX9999999902')).toBe(false);
    expect(isUnknownNumberReply(missing.replace('/tracking/', '/trackings/'), UNKNOWN)).toBe(false);
    expect(isUnknownNumberReply('<html><body>404</body></html>', UNKNOWN)).toBe(false);
    for (const body of ['[]', json([{ date: '2026-03-04T11:48:00Z', state: 'TT_NEW_STATUS' }])]) {
      expect(() => parsePointpackReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    expect(() => parsePointpackReply('<!doctype html><html></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
    for (const body of ['{"status":404}', '{}', '[1]', 'oops', json([{ ...scans[1], state: null }]), json([{ ...scans[1], state: 'D O R' }]),
      json([{ ...scans[1], date: '04.03.2026 11:47' }]), json([{ ...scans[1], date: '2026-02-30T11:47:30' }])]) {
      expect(() => parsePointpackReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the route as the tracking page does and confirms the route before reading its 404 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => (init?.method === 'OPTIONS'
      ? routeAnswer('HEAD,GET,OPTIONS') : reply(missing, 404)));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'px 9999999901' })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl(UNKNOWN));
    expect(String(url)).toBe(`https://www.pointpack.pl/rest/api/v1/tracking/${UNKNOWN}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: expect.objectContaining({ PointpackSourcePortal: 'POINTPACK_WEB' }) });
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'OPTIONS' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => reply(found));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['PX99;99999901', 'ABCDEFGH', 'PX1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('never reads a moved route, another number\'s or another 404, a redirect or a throttle as a missing parcel', async () => {
    const cases: [string, (url: RequestInfo | URL, init?: RequestInit) => Response, string][] = [
      ['route gone', (_url, init) => (init?.method === 'OPTIONS' ? routeAnswer(null, 404) : reply(missing, 404)), 'transport'],
      ['route without GET', (_url, init) => (init?.method === 'OPTIONS' ? routeAnswer('POST') : reply(missing, 404)), 'transport'],
      ['another number', () => reply(missing.replace(UNKNOWN, 'PX9999999902'), 404), 'indeterminate'],
      ['another path', () => reply(missing.replace('/tracking/', '/trackings/'), 404), 'transport'],
      ['proxy 404', () => reply('<html>Not found</html>', 404), 'transport'],
      ['redirect', () => reply('', 302, { Location: '/logowanie' }), 'transport'],
      ['throttle', () => reply('', 429), 'rate_limited'],
      ['web page', () => reply('<!doctype html><html><div id="root"></div></html>'), 'transport'],
    ];
    for (const [name, answer, kind] of cases) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => answer(url, init));
      await expect(adapter(environment(fetcher)).track({ number: UNKNOWN }), name).rejects.toMatchObject({ kind });
    }
  });
});
