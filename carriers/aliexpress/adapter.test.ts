import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult, type CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { keepAdapterHolds, resetAdapterHolds, type AdapterHold, type AdapterHoldStore } from '../../core/runner/holds.js';
import { adapter, CAINIAO_READS, CAINIAO_WINDOW_MS, HANDOVER_MS, CainiaoTracker, fetchCainiao, parseCainiaoTrackingResponse, SLIDER_PAUSE_MS } from './adapter.js';
import { CAINIAO_SENTENCES } from './language.js';
import { CAINIAO_ACTION_STATUS, CAINIAO_NOTICE_ACTIONS, CAINIAO_STATUS, cainiaoActionStage, cainiaoStageByStatus, statusMap } from './status.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { locatePlace } from '../../places/index.js';

const folder = path.dirname(fileURLToPath(import.meta.url));
const carrier = JSON.parse(
  readFileSync(path.join(folder, 'carrier.json'), 'utf8'),
) as { capabilities: string[] };

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(folder, 'fixtures', name), 'utf8'));
}

const CAINIAO_WRONG_NUMBER = 'LP00000000000000';

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The page Cainiao serves in place of the JSON once it flags an address. */
function sliderResponse(): Response {
  return new Response('<!DOCTYPE html><html><body><punish-component />\n<!--rgv587_flag:sm-->\n</body></html>',
    { headers: { 'Content-Type': 'text/html' } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Cainiao wrong-number handling', () => {
  it('recognizes LP references through matching HTTP activity', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(fixture('delivered.json')));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('LP00000000000001', { budgetMs: 1000 })).resolves.toEqual({ known: true, lastActivityAt: '2026-03-04T09:15:00.000Z', finished: true });
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.searchParams.get('mailNos')).toBe('LP00000000000001');
    await expect(instance.recognize!('not a parcel')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not recognize empty internal pending modules or hide wrong identities', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] }))
      .mockResolvedValueOnce(jsonResponse({ module: [{ mailNo: 'LP11111111111111', detailList: [] }] }));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(CAINIAO_WRONG_NUMBER, { budgetMs: 1000 })).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(instance.recognize!(CAINIAO_WRONG_NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'schema' });
  });
  it('maps a matching empty external module to a privacy-safe 404', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      module: [{
        mailNo: CAINIAO_WRONG_NUMBER,
        mailNoSource: 'EXTERNAL',
        detailList: [],
        privateMessage: 'Private upstream details',
      }],
      success: true,
    }));

    try {
      await fetchCainiao(CAINIAO_WRONG_NUMBER);
      throw new Error('Expected the lookup to fail');
    } catch (error) {
      expect(error).toMatchObject({ name: 'NotFoundError', status: 404, kind: 'not_found' });
      expect(String(error)).toContain('Cainiao could not locate the shipment');
      expect(String(error)).not.toContain('Private upstream details');
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    const requested = new URL(String(fetcher.mock.calls[0]![0]));
    expect(requested.searchParams.get('mailNos')).toBe(CAINIAO_WRONG_NUMBER);
  });

  it('keeps a matching non-external empty shipment pending', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      module: [{
        mailNo: CAINIAO_WRONG_NUMBER,
        mailNoSource: 'INTERNAL',
        detailList: [],
      }],
      success: true,
    }));

    await expect(fetchCainiao(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({
      status: 'pending',
      last_status_text: '',
      events: [],
    });
  });

  it('rejects a response describing a different shipment', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      module: [{ mailNo: 'LP11111111111111', detailList: [] }],
      success: true,
    }));

    await expect(fetchCainiao(CAINIAO_WRONG_NUMBER)).rejects.toThrow('different shipment');
  });

  it('reads an empty external record under another id as no record of the shipment, and refuses one with anything in it', async () => {
    const other = { mailNo: 'LP11111111111111', mailNoSource: 'EXTERNAL', detailList: [] };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ module: [other], success: true }))
      .mockResolvedValueOnce(jsonResponse({ module: [{ ...other, status: 'DELIVERED' }], success: true }))
      .mockResolvedValueOnce(jsonResponse({ module: [{ ...other, mailNoSource: 'INTERNAL' }], success: true }));

    await expect(fetchCainiao(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found',
      message: 'Cainiao has no record of the shipment yet' });
    await expect(fetchCainiao(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'schema', message: 'Cainiao returned a different shipment' });
    await expect(fetchCainiao(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'schema', message: 'Cainiao returned a different shipment' });
  });

  it('reports the slider page Cainiao serves in place of the JSON as a challenge', async () => {
    const page = '<!DOCTYPE html>\n<html><head><script src="//example.invalid/punish/qrcode.js"></script></head>'
      + '<body><punish-component />\n<script>window._config_ = { "action": "captcha", "PATH": "/global/detail.json" };</script>'
      + '\n<!--rgv587_flag:sm-->\n</body></html>';
    const fetcher = vi.fn<typeof fetch>(async () => new Response(page, { headers: { 'Content-Type': 'text/html' } }));
    await expect(new CainiaoTracker({ fetcher }).fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({
      name: 'ChallengeError', kind: 'challenge', provider: 'Cainiao',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // Any other page is still no tracking response, and JSON is read even when its wording names the flag.
    const maintenance = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<!DOCTYPE html><html><body>Maintenance</body></html>'));
    await expect(new CainiaoTracker({ fetcher: maintenance }).fetch(CAINIAO_WRONG_NUMBER)).rejects.toThrow('invalid tracking response');
    const flagged = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL',
      detailList: [], statusDesc: '<!--rgv587_flag:sm-->' }] }));
    await expect(new CainiaoTracker({ fetcher: flagged }).fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
  });

  it("reports a redirect to Alibaba's slider as a challenge without a pause, and any other by its target", async () => {
    const moved = (location: string | null) => new Response(null, { status: 302, headers: location ? { Location: location } : {} });
    const pending = () => jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] });
    const slider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(moved('https://global.cainiao.com//_____tmd_____/punish?x5secdata=secret&x5step=1&action=captcha'))
      .mockResolvedValueOnce(pending());
    const tracker = new CainiaoTracker({ fetcher: slider });
    const challenge: unknown = await tracker.fetch(CAINIAO_WRONG_NUMBER).catch((error: unknown) => error);
    expect(challenge).toMatchObject({ name: 'ChallengeError', kind: 'challenge', provider: 'Cainiao' });
    expect(JSON.stringify(challenge)).not.toContain('secret');
    // The spell passes on its own: the next read goes out at once.
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
    expect(slider).toHaveBeenCalledTimes(2);
    expect(slider.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    // Another target is named without its query; so is a redirect without one. iMile's read of the leg goes the same way.
    const elsewhere = vi.fn<typeof fetch>().mockResolvedValueOnce(moved('/error/notice.html?token=secret'))
      .mockResolvedValueOnce(moved(null));
    const other: unknown = await new CainiaoTracker({ fetcher: elsewhere }).fetch(CAINIAO_WRONG_NUMBER).catch((error: unknown) => error);
    expect(other).toMatchObject({ name: 'TransportError', kind: 'transport',
      message: 'Cainiao tracking redirected the read (HTTP 302) to global.cainiao.com/error/notice.html' });
    expect(JSON.stringify(other)).not.toContain('secret');
    await expect(new CainiaoTracker({ fetcher: elsewhere }).detail(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({
      kind: 'transport', message: 'Cainiao tracking redirected the read (HTTP 302) to no readable address' });
  });

  it('sends no read for a while after the slider, through any tracker on the same transport', async () => {
    let now = Date.parse('2026-01-05T08:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const pending = () => jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] });
    const fetcher = vi.fn<typeof fetch>(async () => sliderResponse());
    const tracker = new CainiaoTracker({ fetcher });
    const recognition = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    now += 60_000;
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({
      name: 'RateLimitedError', kind: 'rate_limited', reason: 'self_paced', provider: 'Cainiao', retryAfterMs: SLIDER_PAUSE_MS - 60_000,
    });
    await expect(recognition.recognize!('LP00000000000001', { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    // iMile's reads of Cainiao's leg wait too.
    await expect(new CainiaoTracker({ fetcher }).detail(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // Another transport is judged on its own.
    const other = vi.fn<typeof fetch>(async () => pending());
    await expect(new CainiaoTracker({ fetcher: other }).fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
    // The first read after the pause opens another when it meets the slider again.
    now += SLIDER_PAUSE_MS - 60_000;
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    now += SLIDER_PAUSE_MS - 1;
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 1 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 1;
    fetcher.mockImplementation(async () => pending());
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('sends at most six reads in seventy seconds through one transport, and waits for a turn the lookup has time for', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      vi.setSystemTime(Date.parse('2026-01-05T08:00:00Z'));
      const pending = () => jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] });
      const fetcher = vi.fn<typeof fetch>(async () => pending());
      const tracker = new CainiaoTracker({ fetcher });
      for (let read = 0; read < CAINIAO_READS; read += 1) {
        vi.advanceTimersByTime(1_000);
        await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
      }
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS);
      // The seventh turn comes once the first read has left the window, which is longer than the lookup's ten seconds.
      vi.advanceTimersByTime(4_000);
      await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({
        name: 'RateLimitedError', kind: 'rate_limited', reason: 'self_paced', provider: 'Cainiao', retryAfterMs: 61_000,
      });
      // Every tracker on the transport shares the window, as iMile's reads of Cainiao's leg do.
      await expect(new CainiaoTracker({ fetcher }).detail(CAINIAO_WRONG_NUMBER, { budgetMs: 30_000 })).rejects.toMatchObject({ reason: 'self_paced' });
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS);
      // Five seconds before the turn, the lookup waits for it and reads.
      vi.advanceTimersByTime(56_000);
      const waited = tracker.fetch(CAINIAO_WRONG_NUMBER);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS);
      await vi.advanceTimersByTimeAsync(1);
      await expect(waited).resolves.toMatchObject({ status: 'pending' });
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS + 1);
      // A lookup cancelled while it waits sends nothing and keeps the pacing as its answer.
      const controller = new AbortController();
      const cancelled = tracker.fetch(CAINIAO_WRONG_NUMBER, { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(400);
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced', retryAfterMs: 600 });
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS + 1);
      // A slider met while a lookup waits for its turn ends its wait: it sends nothing.
      await vi.advanceTimersByTimeAsync(600);
      fetcher.mockImplementation(async () => sliderResponse());
      const turns = Promise.allSettled([tracker.fetch(CAINIAO_WRONG_NUMBER), tracker.fetch(CAINIAO_WRONG_NUMBER)]);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await turns).toMatchObject([{ reason: { kind: 'challenge' } }, { reason: { kind: 'rate_limited', reason: 'self_paced' } }]);
      expect(fetcher).toHaveBeenCalledTimes(CAINIAO_READS + 2);
      // Another transport is paced on its own.
      const other = vi.fn<typeof fetch>(async () => pending());
      await expect(new CainiaoTracker({ fetcher: other }).fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes up the reads and the slider pause of the process before it, when the host keeps holds', async () => {
    let now = Date.parse('2026-01-05T08:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const pending = () => jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] });
    const saved = new Map<string, AdapterHold>();
    const store = { load: async () => [...saved.values()], save: async (hold: AdapterHold) => { saved.set(hold.key, structuredClone(hold)); } };
    try {
      await keepAdapterHolds(store);
      const before = new CainiaoTracker({ fetcher: async () => pending() });
      for (let read = 0; read < CAINIAO_READS; read += 1) {
        now += 1_000;
        await before.fetch(CAINIAO_WRONG_NUMBER);
      }
      expect([...saved.values()]).toEqual([{ key: 'cainiao-pace/global.cainiao.com', until: now + 15 * 60_000,
        value: { pause: 0, sent: [5, 4, 3, 2, 1, 0].map((ago) => now - ago * 1_000) } }]);
      // Another transport stands for the next process: a read of its own went out before the saved ones were loaded.
      const fetcher = vi.fn<typeof fetch>(async () => pending());
      const after = new CainiaoTracker({ fetcher });
      const last = [...saved.values()];
      now += 1_000;
      await after.fetch(CAINIAO_WRONG_NUMBER);
      await keepAdapterHolds({ ...store, load: async () => last });
      // The process before it can still be reading: nothing goes out until its last possible read has left the window.
      await expect(after.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ reason: 'self_paced', retryAfterMs: HANDOVER_MS + CAINIAO_WINDOW_MS });
      expect(fetcher).toHaveBeenCalledTimes(1);
      now += HANDOVER_MS + CAINIAO_WINDOW_MS;
      fetcher.mockImplementation(async () => sliderResponse());
      await expect(after.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
      now += 60_000;
      await keepAdapterHolds(store);
      const third = vi.fn<typeof fetch>(async () => pending());
      await expect(new CainiaoTracker({ fetcher: third }).fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({
        reason: 'self_paced', retryAfterMs: SLIDER_PAUSE_MS - 60_000 });
      expect(third).not.toHaveBeenCalled();
      now += SLIDER_PAUSE_MS - 60_000;
      await expect(new CainiaoTracker({ fetcher: third }).fetch(CAINIAO_WRONG_NUMBER)).resolves.toMatchObject({ status: 'pending' });
    } finally {
      resetAdapterHolds();
    }
  });

  it('never sends a seventh read within a minute of the reads of the process before it, whatever that one still sends', async () => {
    const start = Date.parse('2026-01-05T08:00:00Z');
    let now = start;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const reads: number[] = [];
    const tracker = new CainiaoTracker({ fetcher: async () => {
      reads.push(now);
      return jsonResponse({ module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }] });
    } });
    try {
      // The new process loads the pacing as the one before it sent its first read, ten minutes after the last.
      await keepAdapterHolds({ load: async () => [{ key: 'cainiao-pace/global.cainiao.com', until: now + 5 * 60_000,
        value: { pause: 0, sent: [now - 10 * 60_000] } }], save: async () => {} });
      // The old one goes on until the handover ends, with all the reads its window allows.
      for (let ago = CAINIAO_READS - 1; ago >= 0; ago -= 1) reads.push(start + HANDOVER_MS - ago * 1_000);
      const refused: unknown[] = [];
      for (now = start; now < start + 5 * 60_000; now += 1_000) {
        // Too short a budget to wait for a turn.
        await tracker.fetch(CAINIAO_WRONG_NUMBER, { budgetMs: 2_000 }).catch((error: unknown) => refused.push(error));
      }
      reads.sort((left, right) => left - right);
      expect(reads.every((at, index) => index < CAINIAO_READS || at - reads[index - CAINIAO_READS]! > 60_000)).toBe(true);
      expect(refused.every((error) => (error as { reason?: string }).reason === 'self_paced')).toBe(true);
      // The first read of its own goes out as the old one's last leaves the window, and the pace is whole from there.
      expect(reads[CAINIAO_READS]).toBe(start + HANDOVER_MS + CAINIAO_WINDOW_MS);
      expect(reads.length).toBeGreaterThanOrEqual(3 * CAINIAO_READS);
    } finally {
      resetAdapterHolds();
    }
  });

  it('keeps the saved pause when a number is only checked, through a transport that sends nothing', async () => {
    const now = Date.parse('2026-01-05T10:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const save = vi.fn<AdapterHoldStore['save']>(async () => {});
    try {
      await keepAdapterHolds({ load: async () => [], save });
      const slider = adapter({ fetcher: async () => sliderResponse(), recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
      await expect(slider.track({ number: CAINIAO_WRONG_NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
      const paused = save.mock.calls.length;
      expect(save.mock.calls.at(-1)![0]).toMatchObject({ key: 'cainiao-pace/global.cainiao.com', value: { pause: now + SLIDER_PAUSE_MS } });
      const offline = adapter({ fetcher: async () => { throw new TypeError('sends nothing'); }, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
      await expect(offline.track({ number: CAINIAO_WRONG_NUMBER }, { budgetMs: 1 })).rejects.toThrow();
      expect(save).toHaveBeenCalledTimes(paused);
    } finally {
      resetAdapterHolds();
    }
  });

  it('uses the environment fetcher the factory hands the tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      module: [{ mailNo: CAINIAO_WRONG_NUMBER, mailNoSource: 'INTERNAL', detailList: [] }],
    }));
    const global = vi.spyOn(globalThis, 'fetch');

    await expect(new CainiaoTracker({ fetcher }).fetch(CAINIAO_WRONG_NUMBER))
      .resolves.toMatchObject({ status: 'pending' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(global).not.toHaveBeenCalled();
  });
});

describe('Cainiao Express home-delivery numbers', () => {
  const HOME_DELIVERY = 'DOFR0000000000003HD';
  const empty = (mailNoSource: string, mailNo = HOME_DELIVERY) => jsonResponse({ data: [{ mailNo, mailNoSource, detailList: [] }], success: true });
  const endpoint = (call: Parameters<typeof fetch> | undefined) => {
    const url = new URL(String(call?.[0]));
    return `${url.origin}${url.pathname}`;
  };

  it('asks Cainiao Express for a partner\'s parcel that AliExpress\'s feed does not know', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(empty('EXTERNAL'))
      .mockResolvedValueOnce(jsonResponse(fixture('express-in-transit.json')));
    const result = await new CainiaoTracker({ fetcher }).fetch(HOME_DELIVERY);
    expect(fetcher.mock.calls.map(endpoint)).toEqual([
      'https://global.cainiao.com/global/detail.json',
      'https://track.cainiao.com/coe/trace/queryDetail',
    ]);
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('Referer')).toBe('https://global.cainiao.com/newDetail.htm');
    const [url, init] = fetcher.mock.calls[1]!;
    expect(new URL(String(url)).searchParams.get('mailNos')).toBe(HOME_DELIVERY);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get('Referer')).toBe('https://track.cainiao.com/orderTrack');
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Transfer Departure',
      last_update: '2026-04-08T15:20:00+02:00', destination_country: 'FR', destination_country_name: 'France',
    });
    expect(result.delivery_tracking_number).toBeUndefined();
    // Its `location` field gives the town; a country code alone is no place.
    expect(result.events?.map((event) => [event.time, event.location, event.provider_code])).toEqual([
      ['2026-04-08T15:20:00+02:00', '', 'TRANSFER_DEPART'],
      ['2026-04-08T11:05:12+02:00', 'Exampleville', 'SC_SORTING'],
      ['2026-04-08T08:40:30+02:00', 'Exampleville', 'SC_INBOUND'],
      ['2026-04-08T03:10:00+02:00', 'Sample Hub', 'SC_OUTBOUND'],
      ['2026-04-07T13:45:00+02:00', 'Sample Hub', 'SC_INBOUND'],
    ]);
  });

  it("stages a partner's parcel on its way to Cainiao Express", () => {
    const history = [
      ['IN_TRANSIT_FR', 'Shipment is in transit to Cainiao Express', 'in_transit'],
      ['PARTNER_OUTBOUND_FR', "Shipment has left Cainiao Express's partner facility", 'in_transit'],
      ['LABEL_CREATED', 'Shipment data information received', 'registered'],
    ] as const;
    const detailList = history.map(([actionCode, desc], index) => ({ actionCode, desc, timeStr: `2026-04-0${7 - index} 10:00:00`, timeZone: 'GMT+2' }));
    const result = parseCainiaoTrackingResponse({ data: [{ mailNo: HOME_DELIVERY, latestTrace: detailList[0], detailList }] }, HOME_DELIVERY);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual(history.map(([code, , stage]) => [code, stage]));
    const registered = parseCainiaoTrackingResponse({ data: [{ mailNo: HOME_DELIVERY, latestTrace: detailList[2], detailList: [detailList[2]] }] }, HOME_DELIVERY);
    expect(registered).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('reads a home-delivery number neither feed knows as inconclusive, not missing', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(empty('EXTERNAL')).mockResolvedValueOnce(empty('EXTERNAL'));
    await expect(new CainiaoTracker({ fetcher }).fetch(HOME_DELIVERY)).rejects.toMatchObject({
      name: 'IndeterminateError', kind: 'indeterminate', reason: 'portal_not_found', provider: 'Cainiao',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks only AliExpress\'s feed when it has scans, and for any other number', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(fixture('delivered-dofr.json')))
      .mockResolvedValueOnce(empty('EXTERNAL', CAINIAO_WRONG_NUMBER));
    const tracker = new CainiaoTracker({ fetcher });
    await expect(tracker.fetch('DOFR9999999999980HD')).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker.fetch(CAINIAO_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(endpoint)).toEqual(Array(2).fill('https://global.cainiao.com/global/detail.json'));
  });

  it('takes Cainiao Express\'s scans over a seller\'s record awaiting dispatch', async () => {
    // AliExpress's feed can still await the seller's dispatch of a parcel Cainiao Express has scanned.
    const awaiting = () => jsonResponse({ module: [{
      mailNo: HOME_DELIVERY, mailNoSource: 'OTHER', status: 'SELLER_PREPARING', statusDesc: 'Awaiting seller dispatch', detailList: [],
    }] });
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(awaiting())
      .mockResolvedValueOnce(jsonResponse(fixture('express-in-transit.json')));
    await expect(new CainiaoTracker({ fetcher }).fetch(HOME_DELIVERY)).resolves.toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Transfer Departure',
    });
    expect(fetcher.mock.calls.map(endpoint)).toEqual([
      'https://global.cainiao.com/global/detail.json',
      'https://track.cainiao.com/coe/trace/queryDetail',
    ]);
    // Without a scan there, or when it cannot answer, the first feed's answer stands.
    for (const second of [() => empty('INTERNAL', 'DOFR9999999999980HD'), sliderResponse]) {
      const quiet = vi.fn<typeof fetch>().mockResolvedValueOnce(empty('INTERNAL', 'DOFR9999999999980HD')).mockResolvedValueOnce(second());
      await expect(new CainiaoTracker({ fetcher: quiet }).fetch('DOFR9999999999980HD')).resolves.toMatchObject({ status: 'pending', current_stage: 'registered' });
      expect(quiet).toHaveBeenCalledTimes(2);
    }
    // A caller that gives up gets no answer.
    const controller = new AbortController();
    const cancelled = vi.fn<typeof fetch>().mockResolvedValueOnce(awaiting()).mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(new CainiaoTracker({ fetcher: cancelled }).fetch(HOME_DELIVERY, { signal: controller.signal })).rejects.toBeDefined();
  });

  it('keeps either feed\'s slider and a stranger\'s module from reading as an answer', async () => {
    // Each on its own transport: a slider pauses the reads of the transport that met it.
    const global = vi.fn<typeof fetch>(async () => sliderResponse());
    const express = vi.fn<typeof fetch>().mockResolvedValueOnce(empty('EXTERNAL')).mockResolvedValueOnce(sliderResponse());
    const stranger = vi.fn<typeof fetch>().mockResolvedValueOnce(empty('EXTERNAL')).mockResolvedValueOnce(jsonResponse({
      data: [{ mailNo: 'DOFR0000000000004HD', mailNoSource: 'EXTERNAL', status: 'DELIVERED', detailList: [] }], success: true }));
    await expect(new CainiaoTracker({ fetcher: global }).fetch(HOME_DELIVERY)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(new CainiaoTracker({ fetcher: express }).fetch(HOME_DELIVERY)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(new CainiaoTracker({ fetcher: stranger }).fetch(HOME_DELIVERY)).rejects.toMatchObject({ kind: 'schema' });
    expect([global, express, stranger].map((fetcher) => fetcher.mock.calls.length)).toEqual([1, 2, 2]);
  });
});

describe('Cainiao projection', () => {
  it('names the shape of a reply without shipment entries, not its contents', () => {
    expect(() => parseCainiaoTrackingResponse({ success: false, errorCode: 'SYSTEM_BUSY', errorMsg: 'Query LP00000000000001 later', extra: { mailNo: 'LP00000000000001' } }, 'LP00000000000001'))
      .toThrow('Cainiao returned an invalid tracking response: {success:boolean "false", errorCode:string "SYSTEM_BUSY", errorMsg:string "Query # later", extra:object}');
    expect(() => parseCainiaoTrackingResponse('<html></html>', 'LP00000000000001')).toThrow('invalid tracking response: string');
  });

  const delivered = parseCainiaoTrackingResponse(fixture('delivered.json'), 'LP00000000000001');
  const inTransit = parseCainiaoTrackingResponse(fixture('in-transit.json'), 'LP00000000000002');

  it('keeps the whole delivered journey and the partner handoff number', () => {
    expect(delivered).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2026-03-04T10:15:00+01:00',
      // A delivered parcel has no estimate left to show.
      expected_delivery: null,
      delivered_at: '2026-03-04T10:15:00+01:00',
      delivery_tracking_number: 'RA999999987CH',
    });
    expect(delivered.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Delivered', 'delivered'],
      ['Out for delivery', 'out_for_delivery'],
      ['Import customs clearance success', 'in_transit'],
      ['Shipment accepted by the warehouse', 'registered'],
    ]);
  });

  it('keeps the origin scans of a journey longer than twenty events through normalization', () => {
    const intermediate = Array.from({ length: 23 }, (_, index) => ({
      actionCode: 'LH_ARRIVE', standerdDesc: `Transit scan ${index + 1}`,
    }));
    const latest = { actionCode: 'GTMS_SIGNED', standerdDesc: 'Delivered' };
    const origin = { actionCode: 'GWMS_ACCEPT', standerdDesc: 'Shipment accepted by the warehouse' };
    const result = normalizeCarrierResult(parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', latestTrace: latest, detailList: [latest, ...intermediate, origin],
    }] }, 'LP00000000000001'));
    expect(result.events).toHaveLength(25);
    expect(result.events?.at(-1)).toMatchObject({
      provider_code: 'GWMS_ACCEPT', description: 'Shipment accepted by the warehouse', stage: 'registered',
    });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads the town Cainiao writes before a scan\'s wording as its location', () => {
    expect(delivered.events?.map((event) => [event.location, event.description])).toEqual([
      ['Exampleville', 'Delivered'],
      ['Example City', 'Out for delivery'],
      ['', 'Import customs clearance success'],
      ['', 'Shipment accepted by the warehouse'],
    ]);
    const scan = (standerdDesc: string, carrier = 'Example Post') => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', destCpInfo: { cpName: carrier },
      latestTrace: { actionCode: 'GTMS_ACCEPT', standerdDesc }, detailList: [{ actionCode: 'GTMS_ACCEPT', standerdDesc }],
    }] }, 'LP00000000000001');
    expect(scan("[Saint-Étienne-d'Exemple] Received by local delivery company")).toMatchObject({
      last_status_text: 'Received by local delivery company',
      events: [{ location: "Saint-Étienne-d'Exemple", description: 'Received by local delivery company' }],
    });
    // A bracket can name the country first. The town follows with it, and there a town in capitals counts.
    expect(scan('[USA,EXAMPLE CITY] Arrived at local delivery center').events?.[0])
      .toMatchObject({ location: 'EXAMPLE CITY, USA', description: 'Arrived at local delivery center' });
    expect(scan('[ES,Exampleville 99999] Received by local delivery company').events?.[0])
      .toMatchObject({ location: 'Exampleville 99999, ES', description: 'Received by local delivery company' });
    // A US town can come with its state and ZIP code, a town in capitals too.
    expect(scan('[Example City, CA 00000] Arrived at destination country/region sorting center').events?.[0])
      .toMatchObject({ location: 'Example City, CA 00000', description: 'Arrived at destination country/region sorting center' });
    expect(scan('[EXAMPLE CITY, TX 00000] Arrived').events?.[0]).toMatchObject({ location: 'EXAMPLE CITY, TX 00000', description: 'Arrived' });
    // A code a state shares is written out: CA is Canada there, not California.
    expect(scan('[CA,Exampleville] Arrived').events?.[0]).toMatchObject({ location: 'Exampleville, Canada', description: 'Arrived' });
    // A town keeps its postcode, and a country alone is the place, its postcode put first.
    expect(scan('[Exampleville 99999] Package delivered').events?.[0]).toMatchObject({ location: 'Exampleville 99999', description: 'Package delivered' });
    expect(scan('[ES] Out for delivery').events?.[0]).toMatchObject({ location: 'ES', description: 'Out for delivery' });
    expect(scan('[FR] Arrived').events?.[0]).toMatchObject({ location: 'France', description: 'Arrived' });
    expect(scan('[Spain 99999] Arrived at pick-up point').events?.[0])
      .toMatchObject({ location: '99999, Spain', description: 'Arrived at pick-up point' });
    // The bracket is where Cainiao writes the town, so a town in capitals counts alone too, with five
    // letters or several words, and the event keeps the wording as it came.
    expect(scan('[EXAMPLE CITY] Departed from destination country/region sorting center').events?.[0]).toEqual(expect.objectContaining({
      location: 'EXAMPLE CITY', description: 'Departed from destination country/region sorting center',
      original_description: '[EXAMPLE CITY] Departed from destination country/region sorting center',
    }));
    expect(scan('[EXAMPLEVILLE] Arrived').events?.[0]).toMatchObject({ location: 'EXAMPLEVILLE', description: 'Arrived' });
    expect(scan('[EXAMPLEVILLE 99999] Arrived').events?.[0]).toMatchObject({ location: 'EXAMPLEVILLE 99999', description: 'Arrived' });
    expect(scan('Arrived').events?.[0]).not.toHaveProperty('original_description');
    // A town can come with its state's code alone, or between its country and its region.
    for (const [bracket, location] of [['Guarulhos,SP', 'Guarulhos, SP'], ['São Paulo,SP', 'São Paulo, SP'], ['CLINTON, QLD', 'CLINTON, QLD'],
      ['China,金华市,浙江省', '金华市, 浙江省, China'], ['China,上海市,上海市', '上海市, China'], ['IL,באר שבע,מחוז הדרום 0000000', 'באר שבע, מחוז הדרום, Israel']]) {
      expect(scan(`[${bracket}] Arrived`).events?.[0], bracket).toMatchObject({ location, description: 'Arrived' });
    }
    // Other codes, abbreviations, carrier names, numbers and a bracket alone are no place.
    for (const wording of ['[CUSTOMS] Import clearance started', '[Fr] Arrived', '[GOFO] Arrived', '[Example Post] Arrived', '[Post(NL)] Arrived',
      '[Hub 12] Arrived', '[Hub 123456] Arrived', '[ABCD] Arrived', '[Exampleville]', 'Arrived [Exampleville]',
      '[USA,GOFO] Arrived', '[USA,Example Post] Arrived', '[Exampleville,Example City] Arrived',
      '[Exampleville,XX] Arrived', '[GOFO,SP] Arrived', '[Exampleville,金华市,浙江省] Arrived', '[China,GOFO,浙江省] Arrived',
      '[Exampleville, ZZ 00000] Arrived', '[Example Post, CA 00000] Arrived', '[Exampleville, CA 0000] Arrived', '[GOFO, CA 00000] Arrived']) {
      expect(scan(wording).events?.[0]).toMatchObject({ location: '', description: wording });
      expect(scan(wording).last_status_text).toBe(wording);
    }
    // A bracket with no letter or digit is the town left unfilled: the wording drops it and the scan has no place.
    for (const wording of ['[{}] Departed from sorting center', '[] Departed from sorting center', '[ - ] Departed from sorting center']) {
      expect(scan(wording).events?.[0]).toMatchObject({ location: '', description: 'Departed from sorting center', original_description: wording });
      expect(scan(wording).last_status_text).toBe('Departed from sorting center');
    }
    // A bracket can hold the site's whole record: its town and state are the place.
    const record = '[{facilityCode=SP-R-D000, province=SP, city=São Paulo, facilityname=SPRD000}] Arrived at local delivery center';
    expect(scan(record).events?.[0]).toMatchObject({ location: 'São Paulo, SP', description: 'Arrived at local delivery center', original_description: record });
    expect(scan('[{facilityCode=SP-R-D000, facilityname=SPRD000}] Arrived').events?.[0]).toMatchObject({ location: '', description: 'Arrived' });
    // The row stored with the unfilled bracket is the same scan.
    const policy = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: '[{}] Departed from sorting center', location: '', providerCode: 'GTMS_SC_DEPART' };
    expect(policy?.matches?.({ ...stored, description: 'Departed from sorting center' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, description: 'Arrived at sorting center' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, description: 'Arrived at local delivery center', location: 'São Paulo, SP' }, { ...stored, description: record })).toBe(true);
  });

  it("reads Russian Post's operations, which Cainiao relays in its words with the office in front, by Russian Post's own map", () => {
    const relayed = (standerdDesc: string, timeStr: string) => ({ actionCode: 'VISIBLE_UNKOWN', standerdDesc, desc: standerdDesc, timeStr, timeZone: 'GMT+8' });
    const read = (...detailList: ReturnType<typeof relayed>[]) => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', destCountry: 'Russian Federation', status: 'transport', latestTrace: detailList[0], detailList,
    }] }, 'LP00000000000001');
    const start = [
      relayed('[CN CNCANA] Обработка,Прибыло в место международного обмена', '2026-01-03 12:00:00'),
      relayed('[CN 101000] Прием', '2026-01-03 11:00:00'),
      relayed('[CN 101000] Таможенное декларирование,Данные от торговой площадки получены', '2026-01-01 09:00:00'),
    ];
    const inChina = read(relayed('[CN GZSGJHHJ] Таможенное оформление', '2026-01-03 12:01:00'), ...start);
    expect(inChina).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Таможенное оформление' });
    expect(inChina.events?.slice(1).map((event) => [event.stage, event.location, event.description])).toEqual([
      ['in_transit', 'CNCANA', 'Обработка,Прибыло в место международного обмена'],
      ['in_transit', '101000, CN', 'Прием'],
      ['registered', '101000, CN', 'Таможенное декларирование,Данные от торговой площадки получены'],
    ]);
    // In Russia: at the office, a notice that moves nothing, and the hand-over.
    const waiting = relayed('[RU 101000] Обработка,Прибыло в место вручения', '2026-01-20 10:00:00');
    const notice = relayed('[RU 101000] Обработка,Направлено извещение', '2026-01-20 11:00:00');
    expect(read(notice, waiting, ...start)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Обработка,Направлено извещение',
      events: [{ stage: 'pending', stage_source: 'none' }, { stage: 'ready_for_pickup', location: '101000, RU' }, {}, {}, {}] });
    expect(read(relayed('[RU 101000] Вручение,Вручение адресату', '2026-01-21 10:00:00'), waiting, ...start))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-21T10:00:00+08:00' });
    // After a return operation the scans are the way back, as Russian Post's own tracker tells them: whoever the hand-over names, the sender has it.
    const back = relayed('[RU 101000] Возврат,Истек срок хранения', '2026-02-20 10:00:00');
    const moving = relayed('[RU 102000] Обработка,Прибыло в сортировочный центр', '2026-02-22 10:00:00');
    expect(read(back, waiting, ...start)).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null,
      events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'ready_for_pickup' }, {}, {}, {}] });
    expect(read(moving, back, waiting, ...start)).toMatchObject({ status: 'exception', current_stage: 'exception',
      events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'exception', return_state: 'under_way' }, { stage: 'ready_for_pickup' }, {}, {}, {}] });
    for (const handed of ['Вручение,Вручение адресату', 'Вручение', 'Вручение,Вручение отправителю']) {
      const sent = read(relayed(`[CN 101000] ${handed}`, '2026-03-10 10:00:00'), moving, back, waiting, ...start);
      expect(sent, handed).toMatchObject({ status: 'exception', current_stage: 'returned' });
      expect(sent.events?.[0], handed).toMatchObject({ stage: 'returned' });
      expect(sent, handed).not.toHaveProperty('delivered_at');
    }
    // Cainiao's own scan of that hand-over too.
    const signed = { ...relayed('Delivered', '2026-03-10 10:00:00'), actionCode: 'GTMS_SIGNED' };
    expect(read(signed, back, waiting, ...start)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(read(signed, waiting, ...start)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // Two letters and a word are a town, and two others no country.
    expect(read(relayed('[LA PLATA] Прием', '2026-01-03 11:00:00')).events?.[0]).toMatchObject({ location: 'LA PLATA' });
    expect(read(relayed('[ZZ 101000] Прием', '2026-01-03 11:00:00')).events?.[0]).toMatchObject({ location: '', description: '[ZZ 101000] Прием' });
    // The row stored with the office in its wording is the same scan.
    const policy = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true });
    const now = { stage: 'in_transit', description: 'Прием', location: '101000, CN', providerCode: 'VISIBLE_UNKOWN' };
    expect(policy?.matches?.(now, { ...now, description: '[CN 101000] Прием', location: '' })).toBe(true);
  });

  it('words a step whose standard wording is the "Carrier update" placeholder with its own', () => {
    const scan = (standerdDesc: string, desc: string) => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', latestTrace: { actionCode: 'SC_TRANS_OUTBOUND_SUCCESS', standerdDesc, desc },
      detailList: [{ actionCode: 'SC_TRANS_OUTBOUND_SUCCESS', standerdDesc, desc }],
    }] }, 'LP00000000000001');
    expect(scan('Carrier update', '[Example City] Package left sorting center of transit')).toMatchObject({
      last_status_text: 'Package left sorting center of transit',
      events: [{ location: 'Example City', description: 'Package left sorting center of transit', provider_code: 'SC_TRANS_OUTBOUND_SUCCESS' }],
    });
    expect(scan('Carrier update', '').events?.[0]?.description).toBe('Carrier update');
    // Any other standard wording stays ahead of the scan's own.
    expect(scan('Departed from sorting center', 'Package left sorting center of transit').events?.[0]?.description)
      .toBe('Departed from sorting center');
  });

  it('words a failed round with the reason its own wording gives', () => {
    const scan = (actionCode: string, standerdDesc: string, desc: string) => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', latestTrace: { actionCode, standerdDesc, desc }, detailList: [{ actionCode, standerdDesc, desc }],
    }] }, 'LP00000000000001');
    expect(scan('LM_DELIVERY_FAILURE', 'Delivery Failed', 'Your shipment delivery attempt failed [Recipient not at home]')).toMatchObject({
      last_status_text: 'Delivery Failed: Recipient not at home', current_stage: 'failed_attempt',
      events: [{ description: 'Delivery Failed: Recipient not at home', stage: 'failed_attempt' }],
    });
    // The courier's note alone, with the town in front of the standard sentence.
    expect(scan('GTMS_DEL_FAILURE', '[Example City] Delivery attempt unsuccessful', "<No doorbell and doesn't answer the phone>").events?.[0])
      .toMatchObject({ location: 'Example City', description: "Delivery attempt unsuccessful: No doorbell and doesn't answer the phone" });
    // A standard sentence that gives its reason, an own wording that gives none and another step stay as they came.
    for (const [code, standard, own] of [
      ['GTMS_DEL_FAILURE', 'Delivery attempt unsuccessful.Recipient not at home', '<Nobody home>'],
      ['GTMS_SIGN_FAILURE', 'Delivery failed', 'Delivery failed'],
      ['GTMS_DEL_FAILURE', 'Delivery attempt unsuccessful', '[Example City]'],
      ['GTMS_SIGNED', 'Package delivered', '<Left at the door>'],
    ] as const) expect(scan(code, standard, own).events?.[0]?.description, own).toBe(standard);
    // A row stored without the reason is the same scan, at its place only.
    const matches = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true })!.matches!;
    const stored = { stage: 'failed_attempt', description: 'Delivery Failed', location: '', providerCode: 'LM_DELIVERY_FAILURE' };
    const worded = { ...stored, description: 'Delivery Failed: Recipient not at home' };
    expect(matches(worded, stored)).toBe(true);
    expect(matches({ ...worded, location: 'Example City' }, stored)).toBe(false);
    expect(matches({ ...stored, description: 'Delivery Failed: Address incomplete' }, worded)).toBe(false);
  });

  it('reads each scan at its own GMT offset and ignores the Beijing-based epoch', () => {
    // The fixture's epoch `time` values read timeStr as GMT+8, as the live API does.
    expect(delivered.events?.map((event) => event.time)).toEqual([
      '2026-03-04T10:15:00+01:00', '2026-03-04T07:02:00+01:00', '2026-03-02T19:40:00+01:00', '2026-02-25T09:00:00+08:00',
    ]);
    const scan = (timeZone?: string) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: { actionCode: 'LH_ARRIVE', timeStr: '2026-06-10 07:40:00', timeZone, time: 1781048400000 }, detailList: [],
    }] }, 'LP00000000000001').last_update;
    expect(scan('GMT+5:30')).toBe('2026-06-10T07:40:00+05:30');
    expect(scan('GMT-5')).toBe('2026-06-10T07:40:00-05:00');
    expect(scan('GMT')).toBe('2026-06-10T07:40:00Z');
    // Without a zone the wall clock stays text rather than becoming the epoch's instant.
    expect(scan(undefined)).toBe('2026-06-10 07:40:00');
  });

  it("takes a Portuguese pickup point's own scans on Spain's clock back an hour, and leaves one on the right clock alone", () => {
    const scan = (actionCode: string, timeStr: string, timeZone = 'GMT+0') => ({ actionCode, timeStr, timeZone, desc: '', standerdDesc: `Step ${actionCode}` });
    const read = (scans: ReturnType<typeof scan>[], destCountry = 'Portugal') => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      destCountry, latestTrace: scans[0], detailList: scans }] }, 'LP00000000000001');
    const times = (...query: Parameters<typeof read>) => read(...query).events?.map((event) => new Date(event.time!).toISOString().slice(0, 16));
    const point = [scan('GSTA_SIGN', '2026-01-21 18:25:35'), scan('GSTA_INBOUND', '2026-01-20 16:12:50')];
    const courier = scan('GTMS_DO_DEPART', '2026-01-20 15:10:20');
    expect(times([...point, courier])).toEqual(['2026-01-21T17:25', '2026-01-20T15:12', '2026-01-20T15:10']);
    expect(read([...point, courier])).toMatchObject({ last_update: '2026-01-21T17:25:35Z', delivered_at: '2026-01-21T17:25:35Z' });
    // A courier's scan within the hour before the check-in shows the point's clock is right, for the collection as well.
    expect(times([...point, scan('GTMS_DO_DEPART', '2026-01-20 15:40:20')])).toEqual(['2026-01-21T18:25', '2026-01-20T16:12', '2026-01-20T15:40']);
    // So does a label of another clock, and another country's scans stand as labelled.
    expect(times([...point, courier], 'Israel')).toEqual(['2026-01-21T18:25', '2026-01-20T16:12', '2026-01-20T15:10']);
    expect(times([scan('GSTA_INBOUND', '2026-07-20 16:12:50', 'GMT+1'), scan('GTMS_DO_DEPART', '2026-07-20 15:10:20', 'GMT+1')]))
      .toEqual(['2026-07-20T15:12', '2026-07-20T14:10']);
    // Without a check-in nothing tells the point's clock.
    expect(times([point[0]!, courier])).toEqual(['2026-01-21T18:25', '2026-01-20T15:10']);
  });

  it("reads the delivering carrier's scans labelled GMT+0 on the local clock where that label is wrong, its customs scans as labelled", () => {
    const scan = (actionCode: string, timeStr: string, timeZone: string, standerdDesc = 'Carrier update') => ({ actionCode, timeStr, timeZone, desc: '', standerdDesc });
    const read = (destCountry: string, town = '') => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', destCountry,
      latestTrace: scan('GTMS_DO_DEPART', '2024-11-12 09:27:35', 'GMT+0', `${town}Out for delivery`),
      detailList: [
        scan('GTMS_DO_DEPART', '2024-11-12 09:27:35', 'GMT+0', `${town}Out for delivery`),
        scan('GTMS_ACCEPT', '2024-07-16 21:43:20', 'GMT+0'),
        scan('CC_IM_SUCCESS', '2024-07-15 13:36:50', 'GMT+2'),
        scan('CC_IM_START', '2024-07-15 11:08:10', 'GMT+0'),
      ] }] }, 'LP00000000000001');
    const clocks = (...query: Parameters<typeof read>) => read(...query).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    expect(clocks('Spain,Sampletown')).toEqual([
      ['2024-11-12T09:27:35+01:00', 'Europe/Madrid', 'destination'],
      ['2024-07-16T21:43:20+02:00', 'Europe/Madrid', 'destination'],
      ['2024-07-15T13:36:50+02:00', undefined, undefined],
      ['2024-07-15T11:08:10Z', undefined, undefined],
    ]);
    expect(read('Spain,Sampletown').last_update).toBe('2024-11-12T09:27:35+01:00');
    // A town of the Canary Islands keeps their clock.
    expect(clocks('Spain', '[Las Palmas] ')?.slice(0, 2)).toEqual([
      ['2024-11-12T09:27:35+00:00', 'Atlantic/Canary', 'destination'],
      ['2024-07-16T21:43:20+02:00', 'Europe/Madrid', 'destination'],
    ]);
    expect(read('Spain', '[Las Palmas] ').last_update).toBe('2024-11-12T09:27:35+00:00');
    expect(clocks('Italy')?.[0]).toEqual(['2024-11-12T09:27:35+01:00', 'Europe/Rome', 'destination']);
    // Canada keeps several clocks: a scan without a town is on Eastern time.
    expect(clocks('Canada')?.slice(0, 2)).toEqual([
      ['2024-11-12T09:27:35-05:00', 'America/Toronto', 'destination'], ['2024-07-16T21:43:20-04:00', 'America/Toronto', 'destination'],
    ]);
    // Elsewhere the label is the instant.
    for (const country of ['Ukraine', 'Saudi Arabia', 'USA', 'France']) {
      expect(clocks(country)?.slice(0, 2)).toEqual([['2024-11-12T09:27:35Z', undefined, undefined], ['2024-07-16T21:43:20Z', undefined, undefined]]);
    }
  });

  it("reads the delivering carrier's scan labelled GMT+8 on the clock another action of its step states", () => {
    const scan = (actionCode: string, timeStr: string, timeZone: string) => ({ actionCode, timeStr, timeZone, desc: '', standerdDesc: 'Carrier update' });
    const latest = scan('GTMS_DELIVERING', '2024-12-17 10:26:17', 'GMT+8');
    const read = (...rest: ReturnType<typeof scan>[]) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: latest,
      detailList: [latest, ...rest] }] }, 'LP00000000000001');
    const spain = read(scan('GTMS_DO_DEPART', '2024-12-17 10:26:17', 'GMT+1'), scan('GTMS_SC_ARRIVE', '2024-12-17 06:31:40', 'GMT+8'),
      scan('GTMS_ACCEPT', '2024-12-17 06:31:42', 'GMT+1'), scan('LH_HO_IN_SUCCESS', '2024-12-09 06:31:40', 'GMT+8'));
    expect(spain.events?.map((event) => event.time)).toEqual(['2024-12-17T10:26:17+01:00', '2024-12-17T10:26:17+01:00', '2024-12-17T06:31:40+01:00',
      '2024-12-17T06:31:42+01:00', '2024-12-09T06:31:40+08:00']);
    expect(spain.last_update).toBe('2024-12-17T10:26:17+01:00');
    // On its own, or beside two other clocks, it keeps its label.
    expect(read().events?.[0]?.time).toBe('2024-12-17T10:26:17+08:00');
    expect(read(scan('GTMS_DO_DEPART', '2024-12-17 10:26:17', 'GMT+1'), scan('GTMS_DO_ARRIVE', '2024-12-17 10:26:18', 'GMT+2')).events?.[0]?.time)
      .toBe('2024-12-17T10:26:17+08:00');
  });

  it('reads a zone-less notice that Cainiao recorded itself on the Beijing clock', () => {
    const scan = (timeStr: string, time: unknown, timeZone?: string) => ({ actionCode: 'LAST_MILE_ASN_NOTIFY', timeStr, time, timeZone });
    const departed = { actionCode: 'SC_OUTBOUND_SUCCESS', timeStr: '2026-06-10 07:39:39', timeZone: 'GMT+8', time: 1781048379000 };
    // The notice's epoch keeps milliseconds and renders to its timeStr in Beijing.
    const notice = scan('2026-06-10 07:40:16', 1781048416947, '');
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: notice, detailList: [notice, departed],
    }] }, 'LP00000000000001');
    expect(result.last_update).toBe('2026-06-10T07:40:16+08:00');
    expect(result.events?.map((event) => event.time)).toEqual(['2026-06-10T07:40:16+08:00', '2026-06-10T07:39:39+08:00']);
    const time = (latestTrace: unknown) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace, detailList: [],
    }] }, 'LP00000000000001').last_update;
    expect(time(scan('2026-06-10 07:40:16', 1781048416947))).toBe('2026-06-10T07:40:16+08:00');
    // A whole-second epoch can be a reading of the text, and one that disagrees with it is no record of it.
    expect(time(scan('2026-06-10 07:40:16', 1781048416000, ''))).toBe('2026-06-10 07:40:16');
    expect(time(scan('2026-06-10 01:40:16', 1781048416947, ''))).toBe('2026-06-10 01:40:16');
    expect(time(scan('2026-06-10 07:40:16', '1781048416947', ''))).toBe('2026-06-10 07:40:16');
    // A zone the adapter cannot read is still a zone: it is not replaced by Beijing's.
    expect(time(scan('2026-06-10 07:40:16', 1781048416947, 'CET'))).toBe('2026-06-10 07:40:16');
  });

  it("reads the courier's data alone, under Cainiao's code for a scan it has no name for, as registered", () => {
    const scan = (actionCode: string, timeStr: string, standerdDesc: string) => ({ actionCode, timeStr, timeZone: 'GMT+8', desc: '', standerdDesc });
    const read = (...detailList: ReturnType<typeof scan>[]) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      destCountry: 'Italy', latestTrace: detailList[0], detailList }] }, 'LP00000000000001');
    const announced = scan('UNKNOWN', '2026-12-01 09:10:00', 'Shipment not yet received or processed');
    expect(read(announced)).toMatchObject({ status: 'pending', current_stage: 'registered', events: [{ stage: 'registered' }] });
    expect(read(scan('PU_PICKUP_SUCCESS', '2026-12-02 15:25:00', 'Received by logistics company'), announced))
      .toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }] });
  });

  it("reads customs' scans into Switzerland on the clock of the delivering carrier's scan of the same second", () => {
    const scan = (actionCode: string, timeStr: string, timeZone: string) => ({ actionCode, timeStr, timeZone, desc: '', standerdDesc: 'Example step' });
    const detailList = [scan('CC_IM_SUCCESS', '2026-12-10 15:12:00', 'GMT+2'), scan('GTMS_SC_ARRIVE', '2026-12-10 15:12:00', 'GMT+1'),
      scan('CC_IM_START', '2026-12-10 14:26:00', 'GMT+2'), scan('GTMS_ACCEPT', '2026-12-10 14:26:00', 'GMT+1'), scan('CC_HO_IN_SUCCESS', '2026-12-10 08:17:00', 'GMT+2')];
    const read = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: detailList[0], detailList }] }, 'LP00000000000001');
    expect(read.events?.map((event) => event.time)).toEqual(['2026-12-10T15:12:00+01:00', '2026-12-10T15:12:00+01:00',
      '2026-12-10T14:26:00+01:00', '2026-12-10T14:26:00+01:00', '2026-12-10T08:17:00+02:00']);
    expect(read.last_update).toBe('2026-12-10T15:12:00+01:00');
  });

  it("reads the flight out of China labelled with an American offset on the clock of its handover to the airline", () => {
    const scan = (actionCode: string, timeStr: string, timeZone: string) => ({ actionCode, timeStr, timeZone, desc: '', standerdDesc: 'Example step' });
    const departed = scan('LH_DEPART', '2026-06-12 19:40:00', 'GMT-5');
    const handed = scan('LH_HO_AIRLINE', '2026-06-12 14:25:00', 'GMT+8');
    const read = (...detailList: ReturnType<typeof scan>[]) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: detailList[0], detailList }] }, 'LP00000000000001');
    const out = read(departed, handed, scan('LH_HO_IN_SUCCESS', '2026-06-11 01:20:30', 'GMT+8'));
    expect(out.events?.map((event) => event.time)).toEqual(['2026-06-12T19:40:00+08:00', '2026-06-12T14:25:00+08:00', '2026-06-11T01:20:30+08:00']);
    expect(out.last_update).toBe('2026-06-12T19:40:00+08:00');
    // The arrival keeps its own label, and so does a flight on from where the parcel landed, or one without a handover in China.
    const landed = scan('LH_ARRIVE', '2026-06-12 02:10:00', 'GMT-5');
    expect(read(scan('LH_ARRIVE', '2026-06-13 02:10:00', 'GMT-5'), departed, handed).events?.map((event) => event.time?.slice(-6))).toEqual(['-05:00', '+08:00', '+08:00']);
    // Landed the same evening by its local clock, half a day after the departure.
    expect(read(departed, scan('LH_ARRIVE', '2026-06-12 18:30:00', 'GMT-5'), handed).events?.map((event) => event.time))
      .toEqual(['2026-06-12T19:40:00+08:00', '2026-06-12T18:30:00-05:00', '2026-06-12T14:25:00+08:00']);
    expect(read(departed, landed, handed).events?.[0]?.time).toBe('2026-06-12T19:40:00-05:00');
    expect(read(departed, { ...handed, timeZone: 'GMT-5' }).events?.[0]?.time).toBe('2026-06-12T19:40:00-05:00');
    expect(read(departed).events?.[0]?.time).toBe('2026-06-12T19:40:00-05:00');
    // Europe's label stands: nothing shows it wrong.
    expect(read({ ...departed, timeZone: 'GMT+1' }, handed).events?.[0]?.time).toBe('2026-06-12T19:40:00+01:00');
  });

  it("reads the import clearance start Cainiao copies from Correios' receipt, at the same second as the acceptance, as no step", () => {
    const scan = (actionCode: string, timeStr: string, standerdDesc: string) => ({ actionCode, timeStr, timeZone: 'GMT+8', desc: '', standerdDesc });
    const started = scan('CC_IM_START', '2026-06-12 11:25:17', 'Import customs clearance started');
    const accepted = scan('GTMS_ACCEPT', '2026-06-12 11:25:17', 'Received by local delivery company');
    const cleared = scan('CC_IM_SUCCESS', '2026-06-12 11:26:18', 'Import customs clearance complete');
    const departed = scan('LH_DEPART', '2026-06-10 05:09:00', 'Departed from departure country/region');
    const stages = (detailList: readonly Record<string, unknown>[]) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: detailList[0], detailList }] }, 'LP00000000000001');
    const copied = stages([cleared, started, accepted, departed]);
    expect(copied.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['CC_IM_SUCCESS', 'in_transit', undefined], ['CC_IM_START', 'pending', 'none'], ['GTMS_ACCEPT', 'in_transit', undefined],
      ['LH_DEPART', 'in_transit', undefined],
    ]);
    // Newest of the two, it leaves the parcel at the acceptance.
    expect(stages([started, accepted, departed])).toMatchObject({ current_stage: 'in_transit' });
    // A clearance start of its own, at another second, is customs.
    const own = stages([accepted, scan('CC_IM_START', '2026-06-11 08:00:00', 'Import customs clearance started'), departed]);
    expect(own.events?.[1]).toMatchObject({ provider_code: 'CC_IM_START', stage: 'customs' });
  });

  it('reads an import clearance start filed before the parcel left the departure hub as no step', () => {
    const scan = (actionCode: string, timeStr: string, standerdDesc: string) => ({ actionCode, timeStr, timeZone: 'GMT+8', desc: '', standerdDesc });
    const hub = scan('LH_HO_IN_SUCCESS', '2026-06-10 06:39:12', 'Arrived at departure transport hub');
    const started = scan('CC_IM_START', '2026-06-10 18:46:51', 'Import customs clearance started');
    const exported = scan('CC_EX_SUCCESS', '2026-06-11 01:29:12', 'Export customs clearance complete');
    const departed = scan('LH_DEPART', '2026-06-11 06:03:00', 'Departed from departure country/region');
    const parse = (detailList: readonly Record<string, unknown>[]) => parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: detailList[0], detailList }] }, 'LP00000000000001');
    expect(parse([departed, exported, started, hub]).events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['LH_DEPART', 'in_transit'], ['CC_EX_SUCCESS', 'in_transit'], ['CC_IM_START', 'pending'], ['LH_HO_IN_SUCCESS', 'in_transit'],
    ]);
    // Newest, it leaves the parcel at the hub.
    expect(parse([started, hub])).toMatchObject({ current_stage: 'in_transit' });
    // After the flight left, the start is customs.
    expect(parse([started, departed, exported, hub]).events?.[0]).toMatchObject({ provider_code: 'CC_IM_START', stage: 'customs' });
  });

  it("gives Cainiao's notice to the last-mile courier no stage of its own, the parcel at its newest scan", () => {
    const scan = (actionCode: string, timeStr: string, desc = '', standerdDesc = 'Carrier update') => ({ actionCode, timeStr, timeZone: 'GMT+8', desc, standerdDesc });
    const departed = scan('SC_OUTBOUND_SUCCESS', '2026-06-10 07:39:39', '', 'Departed from sorting center');
    const forecast = scan('LAST_MILE_ASN_NOTIFY', '2026-06-10 07:40:16', 'Last-mile delivery forecast');
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: forecast, detailList: [forecast, departed],
    }] }, 'LP00000000000001');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Last-mile delivery forecast',
      last_update: '2026-06-10T07:40:16+08:00' });
    expect(result.events?.map((event) => [event.provider_code, event.description, event.stage])).toEqual([
      ['LAST_MILE_ASN_NOTIFY', 'Last-mile delivery forecast', 'pending'],
      ['SC_OUTBOUND_SUCCESS', 'Departed from sorting center', 'in_transit'],
    ]);
    expect(result.events?.[0]).toMatchObject({ stage_source: 'none' });
    expect(result.events?.[1]).not.toHaveProperty('stage_source');
    // Worded only by the placeholder, after import customs started, it leaves the parcel in customs, under the
    // scan's wording, while it stays the last update. Its row takes Cainiao's wording for the notice.
    const placeholder = scan('LAST_MILE_ASN_NOTIFY', '2026-06-10 09:00:00');
    const customs = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: placeholder, detailList: [placeholder, scan('CC_IM_START', '2026-06-10 08:00:00', '', 'Import customs clearance started'), departed],
    }] }, 'LP00000000000001');
    expect(customs).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Import customs clearance started',
      last_update: '2026-06-10T09:00:00+08:00' });
    expect(customs.events?.[0]).toMatchObject({ description: 'Last-mile delivery forecast' });
    // A row stored with the placeholder takes that wording at the same instant and place.
    const policy = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Carrier update', location: '', providerCode: 'LAST_MILE_ASN_NOTIFY' };
    expect(policy?.matches?.({ ...stored, description: 'Last-mile delivery forecast' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, description: 'Last-mile delivery forecast', providerCode: 'SC_OUTBOUND_SUCCESS' }, stored)).toBe(false);
    // Seconds after a departure from a placed sorting center, the headline keeps the departure without its town.
    const outbound = scan('SC_OUTBOUND_SUCCESS', '2026-06-10 08:59:19', '', '[Example Town] Departed from sorting center');
    const placed = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: placeholder, detailList: [placeholder, outbound] }] },
      'LP00000000000001');
    expect(placed).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Departed from sorting center' });
    expect(customs.events?.[0]).toMatchObject({ stage: 'pending', stage_source: 'none' });
    // An order turned from a self-pickup into a home delivery moves no parcel either.
    const converted = scan('PARCEL_ORDER_INFO_UPDATE', '2026-06-10 09:00:00', '', 'Self-pickup converted to home delivery');
    const order = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: converted, detailList: [converted, departed] }] }, 'LP00000000000001');
    expect(order).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(order.events?.[0]).toMatchObject({ stage: 'pending', stage_source: 'none' });
    expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: 'PARCEL_ORDER_INFO_UPDATE', description: 'Self-pickup converted to home delivery' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    // Before any scan, a notice leaves the parcel pending.
    const alone = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: placeholder, detailList: [placeholder] }] }, 'LP00000000000001');
    expect(alone.events?.[0]).toMatchObject({ stage: 'pending', stage_source: 'none', description: 'Last-mile delivery forecast' });
    expect(alone.last_status_text).toBe('Last-mile delivery forecast');
    // Another notice worded only by the placeholder has no wording of Cainiao's to take.
    const failed = scan('SC_TRANS_INBOUND_FAILURE', '2026-06-10 09:00:00');
    expect(parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: failed, detailList: [failed, departed] }] },
      'LP00000000000001').events?.[0]).toMatchObject({ description: 'Carrier update' });
  });

  it('keeps a flight out dated at midnight as its day', () => {
    const scan = (actionCode: string, timeStr: string) => ({ actionCode, timeStr, timeZone: 'GMT+8', time: 1781020800000 });
    const leaving = scan('LH_HO_AIRLINE', '2026-06-10 00:00:00');
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: leaving,
      detailList: [leaving, scan('LH_DEPART', '2026-06-10 00:00:00'), scan('CC_EX_SUCCESS', '2026-06-09 00:00:00'), scan('LH_HO_IN_SUCCESS', '2026-06-08 09:48:49')],
    }] }, 'LP00000000000001');
    expect(result.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-06-10', '2026-06-10', '2026-06-09T00:00:00+08:00', '2026-06-08T09:48:49+08:00',
    ]);
    expect(result.events?.[0]?.time).toBeUndefined();
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-06-10' });
    // A flight with a time keeps it.
    const timed = scan('LH_DEPART', '2026-06-10 05:57:00');
    expect(parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: timed, detailList: [timed] }] },
      'LP00000000000001').events?.[0]).toMatchObject({ time: '2026-06-10T05:57:00+08:00' });
  });

  it('holds a flight dated by its day before a timed export clearance as a planned step, not a scan', () => {
    const scan = (actionCode: string, timeStr: string, standerdDesc: string) => ({ actionCode, timeStr, timeZone: 'GMT+8', desc: '', standerdDesc });
    const cleared = scan('CC_EX_SUCCESS', '2026-06-13 13:00:47', 'Export customs clearance complete');
    const started = scan('CC_EX_START', '2026-06-13 12:33:24', 'Export customs clearance started');
    const leaving = scan('LH_HO_AIRLINE', '2026-06-10 00:00:00', 'Leaving from departure country/region');
    const departed = scan('LH_DEPART', '2026-06-10 00:00:00', 'Departed from departure country/region');
    const hub = scan('LH_HO_IN_SUCCESS', '2026-06-09 17:18:34', 'Arrived at departure transport hub');
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      latestTrace: cleared, detailList: [cleared, started, leaving, departed, hub],
    }] }, 'LP00000000000001');
    // The parcel was still clearing export three days after the flight's day: the line booked it, the parcel did not leave.
    expect(result.events?.map((event) => event.provider_code)).toEqual(['CC_EX_SUCCESS', 'CC_EX_START', 'LH_HO_IN_SUCCESS']);
    expect(result.planned_events).toEqual([
      { local_time: '2026-06-10', description: 'Leaving from departure country/region', stage: 'in_transit' },
      { local_time: '2026-06-10', description: 'Departed from departure country/region', stage: 'in_transit' },
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Export customs clearance complete',
      last_update: '2026-06-13T13:00:47+08:00' });
    // Listed after the hub's scans, the flight is the departure's day; a timed departure after it leaves it a scan too.
    const flown = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001', latestTrace: departed,
      detailList: [scan('LH_DEPART', '2026-06-14 09:20:00', 'Departed from departure country/region'), { ...leaving, timeStr: '2026-06-14 00:00:00' },
        cleared, started, hub],
    }] }, 'LP00000000000001');
    expect(flown.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-06-14T09:20:00+08:00', '2026-06-14', '2026-06-13T13:00:47+08:00', '2026-06-13T12:33:24+08:00', '2026-06-09T17:18:34+08:00',
    ]);
    expect(flown).not.toHaveProperty('planned_events');
  });

  it.each(['ra 999.999-987 ch', 'RA999999987CH'])('normalizes the machine-readable partner reference before host validation: %s', (reference) => {
    const result = normalizeCarrierResult(parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      copyRealMailNo: reference, latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
    }] }, 'LP00000000000001'));
    expect(result.delivery_tracking_number).toBe('RA999999987CH');
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('names the delivering carrier Cainiao names for a plain number it gives no partner number for, where that carrier delivers', () => {
    const parse = (number: string, cpName: string, destCountry: string, copyRealMailNo?: string) => parseCainiaoTrackingResponse({ module: [{
      mailNo: number, destCountry, destCpInfo: { cpName }, ...(copyRealMailNo ? { copyRealMailNo } : {}),
      latestTrace: { actionCode: 'GTMS_ACCEPT', standerdDesc: 'Received by local delivery company' },
      detailList: [{ actionCode: 'GTMS_ACCEPT', standerdDesc: 'Received by local delivery company' }],
    }] }, number);
    expect(parse('1000000001', 'Blue Express', 'Chile')).toMatchObject({ delivery_carrier: 'blue-express' });
    expect(parse('1000000001', 'Blue Express', 'Chile').delivery_tracking_number).toBeUndefined();
    // Detection suggests AliExpress for this one, and it is Blue Express's all the same.
    expect(parse('3799999991', 'Blue Express', 'Chile')).toMatchObject({ delivery_carrier: 'blue-express' });
    // Cainiao's echo of the number asked is no partner number.
    expect(parse('1000000001', 'Blue Express', 'Chile', '1000000001')).toMatchObject({ delivery_carrier: 'blue-express' });
    // Not a carrier that does not deliver in the destination country, nor one Cainiao gives a partner number for,
    // nor for one of Cainiao's own numbers.
    expect(parse('1000000001', 'Blue Express', 'France').delivery_carrier).toBeUndefined();
    expect(parse('1000000001', 'Blue Express', 'Chile', 'RA999999987CH').delivery_carrier).toBeUndefined();
    expect(parse('LP00000000000001', 'Blue Express', 'Chile').delivery_carrier).toBeUndefined();
    expect(parse('1000000001', 'Example Post', 'Chile').delivery_carrier).toBeUndefined();
  });

  it('uses display prose only when the machine-readable reference is invalid', () => {
    const result = normalizeCarrierResult(parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000001',
      copyRealMailNo: 'bad?number', realMailNo: 'Handover reference: ra999999987ch', detailList: [],
    }] }, 'LP00000000000001'));
    expect(result.delivery_tracking_number).toBe('RA999999987CH');
  });

  it('reports the estimate as a window while the parcel is still moving', () => {
    expect(inTransit).toMatchObject({
      status: 'in_transit',
      current_stage: 'in_transit',
      expected_delivery: '2026-03-12',
      expected_delivery_from: '2026-03-10',
    });
  });

  it('reads the estimate written as digits, and a window with one bound as that day', () => {
    const estimate = (globalEtaInfo: unknown) => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000002', globalEtaInfo, latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
    }] }, 'LP00000000000002');
    expect(estimate({ deliveryMinTime: '1773100800000', deliveryMaxTime: '1773273600000' }))
      .toMatchObject({ expected_delivery: '2026-03-12', expected_delivery_from: '2026-03-10' });
    const single = estimate({ deliveryMinTime: 1773100800000 });
    expect(single.expected_delivery).toBe('2026-03-10');
    expect(single).not.toHaveProperty('expected_delivery_from');
    // Seconds, text or nothing are no estimate.
    for (const bounds of [{ deliveryMaxTime: 1773273600 }, { deliveryMaxTime: 'Mar 12' }, {}]) {
      expect(estimate(bounds).expected_delivery).toBeNull();
    }
  });

  it('never reads a station signature as a delivery', () => {
    const result = parseCainiaoTrackingResponse({
      module: [{
        mailNo: 'LP00000000000003',
        latestTrace: { actionCode: 'GTMS_STA_SIGNED', standerdDesc: 'Arrived at the pickup station' },
        detailList: [{ actionCode: 'GTMS_STA_SIGNED', standerdDesc: 'Arrived at the pickup station' }],
      }],
    }, 'LP00000000000003');

    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(result.events?.[0]?.stage).toBe('ready_for_pickup');
  });

  it('keeps each milestone stable as the parcel moves from customs to collection', () => {
    const journey = [
      ['PU_PICKUP_SUCCESS', 'Received by logistics company', 'accepted'],
      ['CC_EX_START', 'Export customs clearance started', 'in_transit'],
      ['CC_EX_SUCCESS', 'Export customs clearance complete', 'in_transit'],
      ['CC_HO_IN_SUCCESS', 'Arrived at customs', 'customs'],
      ['CC_IM_START', 'Import customs clearance started', 'customs'],
      ['CC_IM_EXCEPTION', "Import customs clearance delay.We're inspecting your order", 'customs'],
      ['CC_IM_SUCCESS', 'Import customs clearance complete', 'in_transit'],
      // A hand-over the local company turned down before the parcel arrived, then its receipt.
      ['GTMS_ACCEPT_FAILURE', 'Package not accepted by local delivery company.Package not yet arrived in local destination/destination country', 'in_transit'],
      ['GTMS_ACCEPT', 'Received by local delivery company', 'in_transit'],
      ['GTMS_RELABEL', 'Tracking number changed', 'in_transit'],
      // "Delivered" to the courier that brings the parcel, not to the recipient.
      ['GTMS_HO_IN_SUCCESS', 'Your package has been delivered to the last mile carrier', 'in_transit'],
      ['GTMS_DO_ARRIVE', 'Arrived at local delivery center', 'in_transit'],
      ['GTMS_STATION_OUT', 'Delivery in process. Now left facility.', 'in_transit'],
      ['GTMS_DO_DEPART', 'Out for delivery', 'out_for_delivery'],
      ['GTMS_STA_SIGNED', 'Arrived at pick-up point. Package available for collection.', 'ready_for_pickup'],
      ['GTMS_SIGNED', 'Package delivered', 'delivered'],
    ] as const;
    for (let index = 0; index < journey.length; index++) {
      const history = journey.slice(0, index + 1).reverse();
      const scans = history.map(([actionCode, standerdDesc]) => ({ actionCode, standerdDesc }));
      const result = normalizeCarrierResult(parseCainiaoTrackingResponse({ module: [{
        mailNo: 'LP00000000000001', latestTrace: scans[0], detailList: scans,
      }] }, 'LP00000000000001'));
      expect(result.current_stage).toBe(journey[index]![2]);
      expect(result.events?.map((event) => event.stage)).toEqual(history.map((row) => row[2]));
      for (const [code, wording, stage] of history) {
        expect(statusMap.stage(code, wording.toLowerCase())).toBe(stage);
      }
    }
  });

  it('places a numbered arrondissement while leaving facility codes and named carriers alone', () => {
    const project = (place: string, cpName = 'Example Post') => normalizeCarrierResult(parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', destCpInfo: { cpName }, latestTrace: { actionCode: 'GTMS_SIGNED' },
      detailList: [{ actionCode: 'GTMS_SIGNED', standerdDesc: `[${place}] Package delivered` }],
    }] }, 'LP00000000000001'));
    const event = project('PARIS 12E ARRONDISSEMENT').events?.[0];
    expect(event).toMatchObject({ location: 'PARIS 12E ARRONDISSEMENT', description: 'Package delivered' });
    expect(locatePlace(event!.location, { countries: ['FR'] })).toMatchObject({ country: 'FR', precision: 'city' });
    for (const place of ['HUB 12', 'GOFO', 'PARIS 99E ARRONDISSEMENT']) {
      expect(project(place).events?.[0]?.location).toBeUndefined();
    }
    // A town in capitals with its postcode is the town's place.
    expect(project('PARIS 75012').events?.[0]?.location).toBe('PARIS 75012');
    expect(project('PARIS 12E ARRONDISSEMENT', 'PARIS 12E ARRONDISSEMENT').events?.[0]?.location).toBeUndefined();
  });

  it.each(['LP00000000000001', 'lp 00000000000001'])('does not advertise the queried number as a handoff: %s', (copyRealMailNo) => {
    expect(parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', copyRealMailNo, detailList: [],
    }] }, 'LP00000000000001')).not.toHaveProperty('delivery_tracking_number');
  });

  it('names no partner for a number of Cainiao’s own, so an Ecoscooting reference hands over to Ecoscooting', () => {
    const reference = 'CNPRT00000001234000000001';
    const result = parseCainiaoTrackingResponse({ module: [{
      mailNo: reference, copyRealMailNo: 'CNG12345678901234', destCountry: 'Portugal', latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
    }] }, reference);
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(deliveryHandoff('aliexpress', reference, result)).toEqual({ carrier: 'ecoscooting', number: reference, basis: 'reference' });
  });

  it('stages the legs between the linehaul and the local partner, and keeps every action code', () => {
    const scans = [
      ['GTMS_SC_DEPART', '[Exampleville] Departed from destination country/region sorting center'],
      ['TD_TRANS_ARRIVE_DCP', 'Awaiting for transit to final delivery office'],
      ['TD_TRANSWH_OUTBOUND', 'Leaving transit country/region'],
      ['LH_HO_OUT_SUCCESS', 'Handed over from linehaul office'],
      ['NEW_UNSEEN_CODE', 'Synthetic scan'],
    ];
    const reply = (detailList: Array<{ actionCode: string; standerdDesc: string }>) => parseCainiaoTrackingResponse({
      module: [{ mailNo: 'LP00000000000004', latestTrace: detailList[0], detailList }],
    }, 'LP00000000000004');
    const result = reply(scans.map(([actionCode, standerdDesc]) => ({ actionCode: actionCode!, standerdDesc: standerdDesc! })));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events?.map((event) => [event.provider_code, event.description, event.stage])).toEqual([
      ['GTMS_SC_DEPART', 'Departed from destination country/region sorting center', 'in_transit'],
      ['TD_TRANS_ARRIVE_DCP', 'Awaiting for transit to final delivery office', 'in_transit'],
      ['TD_TRANSWH_OUTBOUND', 'Leaving transit country/region', 'in_transit'],
      ['LH_HO_OUT_SUCCESS', 'Handed over from linehaul office', 'in_transit'],
      // An unknown code stays without a stage, and its code goes to review with the wording.
      ['NEW_UNSEEN_CODE', 'Synthetic scan', undefined],
    ]);
    expect(reply([{ actionCode: '', standerdDesc: 'Synthetic scan' }]).events?.[0]).not.toHaveProperty('provider_code');
  });

  it("stages the consolidation warehouse's sign-in in transit, like its departure", () => {
    const signIn = { actionCode: 'CW_SIGN_IN_SUCCESS', standerdDesc: 'Arrived at warehouse' };
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000007', latestTrace: signIn, detailList: [signIn] }] },
      'LP00000000000007');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'CW_SIGN_IN_SUCCESS', stage: 'in_transit' });
  });

  it('reads a failed delivery attempt as one, newest or not', () => {
    const reply = (detailList: Array<{ actionCode: string; standerdDesc: string }>) => parseCainiaoTrackingResponse({
      module: [{ mailNo: 'LP00000000000005', latestTrace: detailList[0], detailList }],
    }, 'LP00000000000005');
    const failed = { actionCode: 'GTMS_DEL_FAILURE', standerdDesc: 'Delivery attempt failed' };
    const outForDelivery = { actionCode: 'GTMS_DO_DEPART', standerdDesc: 'Out for delivery' };
    const latest = reply([failed, outForDelivery]);
    expect(latest).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(latest.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['GTMS_DEL_FAILURE', 'failed_attempt'],
      ['GTMS_DO_DEPART', 'out_for_delivery'],
    ]);
    const retried = reply([{ actionCode: 'GTMS_SIGNED', standerdDesc: 'Delivered' }, failed, outForDelivery]);
    expect(retried).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(retried.events?.[1]).toMatchObject({ provider_code: 'GTMS_DEL_FAILURE', stage: 'failed_attempt' });
  });

  const journey = (codes: string[], globalEtaInfo?: unknown) => parseCainiaoTrackingResponse({ module: [{
    mailNo: 'LP00000000000005',
    globalEtaInfo,
    latestTrace: { actionCode: codes[0], standerdDesc: 'Newest scan' },
    detailList: codes.map((actionCode, index) => ({ actionCode, standerdDesc: `Scan ${codes.length - index}` })),
  }] }, 'LP00000000000005');

  it('clears single and paired estimates after a return to sender', () => {
    for (const eta of [{ deliveryMinTime: '1773100800000' }, { deliveryMinTime: '1773100800000', deliveryMaxTime: '1773273600000' }]) {
      const parcel = journey(['RT_EX_SIGNED'], eta);
      expect(parcel).toMatchObject({ current_stage: 'returned', expected_delivery: null });
      expect(parcel).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('ends the estimate on the way back to the seller and with a cancelled order', () => {
    const eta = { deliveryMinTime: '1773100800000', deliveryMaxTime: '1773273600000' };
    for (const code of ['RT_CW_OUTBOUND', 'RT_EX_PICKUP', 'LAST_MILE_EXCEPTION_RETURN_CALLBACK', 'PICKUP_ORDER_CLOSED_NOTIFY']) {
      const parcel = journey([code, 'GTMS_ACCEPT'], eta);
      expect(parcel, code).toMatchObject({ current_stage: 'exception', expected_delivery: null });
      expect(parcel, code).not.toHaveProperty('expected_delivery_from');
    }
    expect(journey(['GTMS_DEL_FAILURE', 'GTMS_ACCEPT'], eta).expected_delivery).toBe('2026-03-12');
  });

  it('reads the delivery and return codes of local partners and pickup points', () => {
    // A partner accepting the parcel after the hand-off moves it along, and a sorting delay is no fault.
    expect(journey(['LM_SIGN_SUCCESS', 'LM_DELIVERY_DEPART', 'TRANSFER_ARRIVE', 'SC_OUTBOUND', 'TRANSFER_DEPART',
      'SC_SORTING', 'SC_OUTBOUND_FAILURE', 'SL_ACCEPT', 'SC_INBOUND']).events?.map((event) => event.stage)).toEqual([
      'delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
    ]);
    expect(journey(['GTMS_DEL_FAILURE', 'GTMS_DO_DEPART'])).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    // A missed delivery relayed only as the next attempt to come is one too, and the next round follows it.
    expect(journey(['GTMS_RE_DELIVERING', 'GTMS_DO_DEPART'])).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(journey(['GTMS_DO_DEPART', 'GTMS_RE_DELIVERING']).current_stage).toBe('out_for_delivery');
    expect(statusMap.stage('GTMS_RE_DELIVERING', 'a new delivery attempt is ongoing')).toBe('failed_attempt');
    // A pickup point that would not take the parcel in is a failed attempt; one that signed for it holds it for the recipient.
    const atPoint = journey(['PUDO_DELIVERY', 'PUDO_DELIVERY_FAILURE', 'LM_DELIVERY_DEPART']);
    expect(atPoint).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(atPoint.events?.map((event) => event.stage)).toEqual(['ready_for_pickup', 'failed_attempt', 'out_for_delivery']);
    expect(journey(['PUDO_DELIVERY_FAILURE', 'LM_DELIVERY_DEPART'])).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    // The point's own inbound scan holds it there, and its signing is the recipient collecting it.
    const pointCollected = journey(['PUDO_SIGN_SUCCESS', 'PUDO_INBOUND', 'PUDO_DELIVERY']);
    expect(pointCollected).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(pointCollected.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'ready_for_pickup']);
    // A pickup point's own delivery scan is the recipient collecting the parcel.
    const collected = journey(['GTMS_SIGNED', 'GSTA_SIGN', 'GSTA_INBOUND', 'SC_HO_OUT_SUCCESS', 'GTMS_SC_ARRIVE']);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(collected.events?.map((event) => event.stage)).toEqual([
      'delivered', 'delivered', 'ready_for_pickup', 'in_transit', 'in_transit',
    ]);
    const returned = journey(['RT_INBOUND', 'GTMS_SIGN_FAILURE', 'GTMS_DEL_FAILURE', 'GTMS_DO_DEPART', 'TD_TRANS_ARRIVE_DCP',
      'GTMS_STATION_OUT', 'GTMS_DO_ARRIVE']);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned.events?.map((event) => event.stage)).toEqual([
      'returned', 'exception', 'failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit',
    ]);
  });

  it('reads a sorting center turning the parcel away as a fault, not an acceptance', () => {
    const refused = journey(['SC_INBOUND_FAILURE', 'PU_PICKUP_SUCCESS']);
    expect(refused).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(refused.events?.map((event) => event.stage)).toEqual(['exception', 'accepted']);
    // So does the consolidation warehouse; the way back to the seller is under way until the seller signs for it.
    const sentBack = journey(['RT_EX_SIGNED', 'RT_EX_PICKUP', 'RT_CW_OUTBOUND', 'CW_INBOUND_FAILURE', 'CW_SIGN_IN_SUCCESS', 'PU_PICKUP_SUCCESS']);
    expect(sentBack).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(sentBack.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'in_transit', 'accepted']);
    // A recipient's own return, inside their country: "Package delivered" there is the return warehouse signing for it.
    const ownReturn = journey(['RT_SIGNIN', 'RT_CARRIER_PICKUP']);
    expect(ownReturn).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(ownReturn).not.toHaveProperty('delivered_at', expect.any(String));
    expect(ownReturn.events?.map((event) => event.stage)).toEqual(['returned', 'exception']);
    expect(ownReturn.events?.[1]).toMatchObject({ return_state: 'under_way' });
    // A parcel the airline would not take turns back at the departure hub: a problem, then the way back, not transit.
    const turned = journey(['RT_WH_HO_OUT', 'RT_LH_HO', 'LH_HO_AIRLINE_FAILURE', 'LH_HO_IN_SUCCESS', 'SC_OUTBOUND_SUCCESS', 'PU_PICKUP_SUCCESS']);
    expect(turned).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(turned.events?.map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'in_transit', 'in_transit', 'accepted']);
    // So does one the departure country's sorting centre could not send out: back at the warehouse, it leaves for the seller.
    const back = journey(['RT_WH_OUTBOUND', 'SC_OUTBOUND_FAILURE', 'SC_INBOUND', 'PU_PICKUP_SUCCESS']);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.[0]).toMatchObject({ stage: 'exception', return_state: 'under_way' });
  });

  it("words a step the reply leaves as an unfilled template key as Cainiao words that step", () => {
    const result = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000005', detailList: [
      { actionCode: 'RT_CW_OUTBOUND', standerdDesc: 'trackingDescriptionMailno:RT0000000000000' },
      { actionCode: 'CW_INBOUND_FAILURE', standerdDesc: 'Failed delivery at consolidation warehouse' },
    ] }] }, 'LP00000000000005');
    expect(result.events?.[0]).toMatchObject({ description: 'Package returning. Departed from warehouse.', provider_code: 'RT_CW_OUTBOUND', stage: 'exception' });
    expect(JSON.stringify(result)).not.toContain('trackingDescription');
  });

  it("leaves out answers between Cainiao's systems, and the site's record a delivering carrier leaves after its words", () => {
    const real = [{ actionCode: 'GTMS_DO_DEPART', timeStr: '2026-05-06 09:00:00', timeZone: 'GMT+3',
      standerdDesc: 'Out for delivery. [{"city":"Sampletown","province":"Sample{Example}","siteCode":"Example Hub"}] +000 00 000 0000' },
    { actionCode: 'LH_HO_IN_SUCCESS', timeStr: '2026-05-01 09:00:00', timeZone: 'GMT+8', standerdDesc: 'Arrived at departure transport hub' }];
    const answers = [{ actionCode: 'TRANSFER_STA_ARRIVE_CALLBACK', timeStr: '2026-05-07 10:00:00', timeZone: 'GMT+8', standerdDesc: 'Operate success' },
      { actionCode: 'TRANSIT_PORT_REROUTE_CALLBACK', timeStr: '2026-05-07 08:00:00', timeZone: 'GMT+8', standerdDesc: 'preMainCode:EXAMPLE0000001' }];
    const read = (detailList: object[], latestTrace: object) => parseCainiaoTrackingResponse(
      { module: [{ mailNo: 'LP00000000000005', latestTrace, detailList }] }, 'LP00000000000005');
    const result = read([...answers, ...real], answers[0]!);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery.' });
    expect(result.events?.map((event) => event.description)).toEqual(['Out for delivery.', 'Arrived at departure transport hub']);
    // An answer of nothing else keeps its rows, and a callback with words of its own is a scan.
    expect(read(answers, answers[0]!).events).toHaveLength(2);
    expect(read([{ ...answers[0], standerdDesc: 'Example step' }, ...real], real[0]!).events).toHaveLength(3);
  });

  it("reads a pickup order the seller closed, or the sorting centre's cancelled order, as a cancellation", () => {
    expect(journey(['PICKUP_ORDER_CLOSED_NOTIFY'])).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(journey(['SORTING_CENTER_ORDER_CANCEL_SUCCESS_CALLBACK'])).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads an order the seller is still preparing, before any scan, as registered', () => {
    const preparing = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000005', status: 'SELLER_PREPARING', detailList: [] }] },
      'LP00000000000005');
    expect(preparing).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'SELLER_PREPARING', events: [] });
    // Cainiao words the token beside it; the status text takes those words.
    const worded = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000005', status: 'SELLER_PREPARING',
      statusDesc: 'Awaiting seller dispatch', detailList: [] }] }, 'LP00000000000005');
    expect(worded).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Awaiting seller dispatch', events: [] });
  });

  it('claims no stage for an order token it does not know before any scan', () => {
    const unread = parseCainiaoTrackingResponse({ module: [{ mailNo: 'LP00000000000006', status: 'SELLER_SOMETHING_NEW', detailList: [] }] },
      'LP00000000000006');
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: 'SELLER_SOMETHING_NEW', events: [] });
    expect(unread.current_stage).toBeUndefined();
  });

  it('files every recorded code under the stage statuses.json gives it', () => {
    const recorded = JSON.parse(readFileSync(path.join(folder, 'statuses.json'), 'utf8')) as {
      entries: Array<{ code?: string; wording?: string; stage?: string }>;
    };
    for (const entry of recorded.entries) {
      // Without a code, the words of a line behind AliExpress, which the shared rules stage.
      if (!entry.code) continue;
      if (!entry.stage) {
        expect(CAINIAO_NOTICE_ACTIONS.has(entry.code), entry.code).toBe(true);
        expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: entry.code, description: entry.wording ?? '' }).kind, entry.code).toBe('intentional_gap');
        continue;
      }
      const token = CAINIAO_STATUS.get(entry.code);
      // Parcel-level tokens stage a reply without action codes; the map answers action codes.
      const stage = token ? cainiaoStageByStatus()[token] : statusMap.stage(entry.code, normalizeStatusWording(entry.wording ?? 'Synthetic scan'));
      expect(stage, entry.code).toBe(entry.stage);
    }
    for (const code of CAINIAO_ACTION_STATUS.keys()) {
      expect(recorded.entries.find((entry) => entry.code === code)?.stage, code).toBe(cainiaoActionStage(code));
    }
    // The first carrier's sign-in, worded as its pickup is, and the seller's warehouse packing the order.
    expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: 'PU_SIGN_IN_SUCCESS', description: 'Received by logistics company' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: 'GWMS_PICK', description: 'Warehouse packaging complete' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // Under the code Cainiao gives a scan it has no name for, only this sentence is read.
    const unnamed = (description: string) => statusMapAnswer({ carrier: 'aliexpress', providerCode: 'UNKNOWN', description });
    expect(unnamed('Shipment not yet received or processed')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(unnamed('Synthetic scan').kind).toBe('unknown');
    // The same sentences without their code, the town still before one of them. "Carrier update" stands for several steps.
    for (const [description, stage] of [['Processing at sorting center', 'in_transit'], ['[Example Town] Departed from sorting center', 'in_transit'],
      ['Received by logistics company', 'accepted'], ['Processing at warehouse', 'in_transit'], ['Import customs clearance started', 'customs'],
      ['Package ready for shipping from warehouse', 'registered']] as const) {
      expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'aliexpress', providerCode: null, description: 'Carrier update' })).toEqual({ kind: 'unknown' });
    for (const [code, english] of CAINIAO_SENTENCES.map((sentence) => [sentence.code, normalizeStatusWording(sentence.en)] as const)) {
      const uncoded = statusMap.stage(null, english);
      if (uncoded) expect(uncoded, english).toBe(statusMap.stage(code, english));
    }
  });

  it('reads the destination country, and the recipient\'s town Cainiao can add after it as their address', () => {
    const destination = (destCountry: string) => {
      const result = parseCainiaoTrackingResponse({ module: [{
        mailNo: 'LP00000000000001', destCountry, latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
      }] }, 'LP00000000000001');
      return [result.destination_country, result.destination_country_name, result.receiver_address];
    };
    expect(destination('France,Sampletown')).toEqual(['FR', 'France', 'Sampletown']);
    expect(destination(' Germany ')).toEqual(['DE', 'Germany', undefined]);
    expect(destination('英国')).toEqual(['GB', '英国', undefined]);
    expect(destination('Examplestan')).toEqual([undefined, 'Examplestan', undefined]);
    expect(destination(',Sampletown')).toEqual([undefined, undefined, 'Sampletown']);
  });

  it('names the shipping Cainiao\'s page tags a parcel with', () => {
    const service = (mailType?: string) => parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', mailType, latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
    }] }, 'LP00000000000001');
    expect(service('Economy').service_name).toBe('Economy');
    for (const blank of [undefined, '', ' ']) expect(service(blank)).not.toHaveProperty('service_name');
  });
});

describe('Cainiao declared capabilities and privacy', () => {
  const results: CarrierResult[] = [
    parseCainiaoTrackingResponse(fixture('delivered.json'), 'LP00000000000001'),
    parseCainiaoTrackingResponse(fixture('in-transit.json'), 'LP00000000000002'),
    parseCainiaoTrackingResponse(fixture('express-in-transit.json'), 'DOFR0000000000003HD'),
    parseCainiaoTrackingResponse({ module: [{
      mailNo: 'LP00000000000001', mailType: 'Economy', latestTrace: { actionCode: 'LH_ARRIVE' }, detailList: [],
    }] }, 'LP00000000000001'),
  ];
  const checks: Record<string, (result: CarrierResult) => boolean> = {
    history: (result) => (result.events?.length ?? 0) > 0,
    location: (result) => (result.events ?? []).some((event) => Boolean(event.location)),
    eta: (result) => Boolean(result.expected_delivery),
    eta_window: (result) => Boolean(result.expected_delivery_from),
    sender_name: (result) => Boolean(result.sender_name),
    pickup_point: (result) => Boolean(result.pickup_point),
    weight: (result) => result.weight_kg != null,
    dimensions: (result) => Boolean(result.dimensions_text),
    delivered_at: (result) => Boolean(result.delivered_at),
    destination_country: (result) => Boolean(result.destination_country),
    service_name: (result) => Boolean(result.service_name),
    provider_code: (result) => (result.events ?? []).some((event) => Boolean(event.provider_code)),
  };

  it.each(carrier.capabilities)('declares %s and a fixture proves it', (capability) => {
    const check = checks[capability];
    expect(check, `unknown capability ${capability}`).toBeTypeOf('function');
    expect(results.some((result) => check!(result))).toBe(true);
  });

  it('keeps the recipient the module carries, and leaves out the proof of delivery\'s picture', () => {
    expect(results[0]).toMatchObject({ receiver_name: 'Made Up Recipient', receiver_address: 'Example Street 1, 8000 Example City' });
    const projected = JSON.stringify(results[0]);
    for (const value of ['proof-of-delivery', 'signPictureUrl']) {
      expect(projected).not.toContain(value);
    }
  });
});
