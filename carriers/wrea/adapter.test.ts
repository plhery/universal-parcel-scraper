import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, WREA_API, WreaTracker, wreaLookupUrl } from './adapter.js';
import { normalizeWreaNumber, parseWrea } from './parser.js';
import { WREA_MAP, wreaStage } from './status.js';

// Made-up numbers: the synthetic record's waybill, its last-mile number, and one the tracker answers as unknown.
const NUMBER = 'WR9900000017';
const ONWARD = 'WRLM9900000017';
const UNKNOWN = 'WR9900000025';
type Name = 'delivered' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
interface Reply { status: unknown; datas: { tracking_number: unknown; destination: unknown; status: unknown; last_mile: unknown;
  events: { latestInfo: unknown; currentTime: unknown }[] }[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });

describe('WREA numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['WREA', 'WREA LLC']) expect(carrierIdFromName(name), name).toBe('wrea');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('wrea');
  });
});

describe('WREA tracking lookup', () => {
  it('asks the lookup for the whole number over HTTPS, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new WreaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' wr-9900 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(wreaLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(WREA_API);
    expect(asked.protocol).toBe('https:');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ trackingNumber: NUMBER });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'wrea', step: 'direct', outcome: 'ok' }));
  });

  it('reads the page’s layout on the scans’ wall clocks, staged by the shared wording rules', () => {
    const result = parseWrea(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered, Front Door/Porch, LOS ANGELES, CA', last_update: null, last_update_local: '2026-05-14T15:21:00',
      expected_delivery: null, destination_country: 'US', delivery_tracking_number: ONWARD });
    for (const field of ['delivery_carrier', 'canonical_tracking_number']) expect(result).not.toHaveProperty(field);
    expect(result.events!.map(({ local_time: local, description, stage }) => [local, description, stage])).toEqual([
      ['2026-05-14T15:21:00', 'Delivered, Front Door/Porch, LOS ANGELES, CA', 'delivered'],
      ['2026-05-14T07:48:00', 'Out for Delivery', 'out_for_delivery'],
      ['2026-05-13T19:02:00', 'Arrived at delivery facility', 'in_transit'],
      ['2026-05-11T10:30:00', 'Import customs cleared', 'in_transit'],
      ['2026-05-10T06:15:00', 'Arrived at destination airport', 'in_transit'],
      ['2026-05-08T23:40:00', 'Flight departed', 'in_transit'],
      ['2026-05-07T18:05:00', '货物已出库', undefined],
      ['2026-05-06T14:20:00', 'Shipment received at warehouse', 'accepted'],
      ['2026-05-05T09:10:00', 'Shipment information received', 'registered'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
  });

  it('orders the scans newest first and keeps an instant a scan’s offset states', () => {
    const reversed = parseWrea(changed((r) => { r.datas[0]!.events.reverse(); }), NUMBER);
    expect(reversed.events![0]).toMatchObject({ local_time: '2026-05-14T15:21:00', stage: 'delivered' });
    const offset = parseWrea(changed((r) => { r.datas[0]!.events = [{ latestInfo: 'Delivered', currentTime: '2026-05-14T15:21:00-07:00' }]; }), NUMBER);
    expect(offset).toMatchObject({ last_update: '2026-05-14T15:21:00-07:00', current_stage: 'delivered' });
    expect(offset.events![0]).not.toHaveProperty('local_time');
    expect(parseWrea(changed((r) => { r.datas[0]!.events[0]!.currentTime = '2026-05-14 15:21'; }), NUMBER))
      .toMatchObject({ last_update_local: '2026-05-14T15:21:00' });
  });

  it('reads only the entry whose number is the whole number asked', () => {
    expect(() => parseWrea(fixture('delivered'), ONWARD)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWrea(changed((r) => { r.datas[0]!.tracking_number = 'WR9900000033'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWrea(changed((r) => { r.datas.push(r.datas[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseWrea(changed((r) => { r.datas[0]!.tracking_number = 'wr 9900 0000 17'; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('gives the last-mile number without naming the network, and falls back on the parcel’s status wording', () => {
    const onward = (lastMile: unknown) => parseWrea(changed((reply) => { reply.datas[0]!.last_mile = lastMile; }), NUMBER);
    for (const lastMile of [null, {}, { tracking_number: '' }, { tracking_number: NUMBER }, { tracking_number: 'https://example.invalid/x' }]) {
      expect(onward(lastMile), JSON.stringify(lastMile)).not.toHaveProperty('delivery_tracking_number');
    }
    expect(() => onward('WRLM9900000017')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unread = (status: unknown) => parseWrea(changed((reply) => {
      reply.datas[0]!.events = [{ latestInfo: '货物已出库', currentTime: '2026-05-07 18:05:00' }]; reply.datas[0]!.status = status;
    }), NUMBER);
    expect(unread('Delivered')).toMatchObject({ current_stage: 'delivered', last_status_text: '货物已出库' });
    expect(unread('')).toMatchObject({ last_status_text: '货物已出库' });
    expect(parseWrea(changed((reply) => { reply.datas[0]!.destination = ''; }), NUMBER)).not.toHaveProperty('destination_country');
  });

  it('reads the empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseWrea(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseWrea(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWrea({ status: 1, datas: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWrea({ status: 0, datas: [], errCode: 500, msg: 'error' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWrea({ datas: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWrea(changed((r) => { r.datas[0]!.events = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseWrea(changed((r) => { r.datas[0]!.events[0]!.currentTime = '2026-05-31 24:00:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWrea(changed((r) => { r.datas[0]!.events[0]!.latestInfo = 42; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new WreaTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/login' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(raw('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new WreaTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new WreaTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeWreaNumber('wr-9900-0000-17')).toBe(NUMBER);
    for (const number of ['WR99', 'WREAWREA', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeWreaNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new WreaTracker({ fetcher }).fetch('XW')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'wrea', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(WREA_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(WREA_MAP.gaps).toEqual([]);
    expect(wreaStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
  });
});
