import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FITS_CARGO_LOOKUP, FITS_CARGO_PAGE, FitsCargoTracker } from './adapter.js';
import { normalizeFitsCargoNumber, parseFitsCargo } from './parser.js';
import { FITS_CARGO_MAP, fitsCargoStage } from './status.js';

// Made-up waybills with valid check digits: the synthetic record's, and one the tracker cannot fetch.
const NUMBER = '319-12345675';
const UNKNOWN = '319-99000005';
// A made-up token in the place the page's script holds it.
const TOKEN = 'SyntheticToken0000000000000000000000000';
type Reply = { booking: Record<string, unknown> | null; trackingHistory: Record<string, unknown>[] };
const raw = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = () => JSON.parse(raw('delivered')) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture(); change(reply); return reply; };
const PAGE = `<html><head><meta name="csrf-token" content="${TOKEN}"></head><body><script>
const trackUrl = "${FITS_CARGO_LOOKUP}"; const csrfToken = "${TOKEN}";</script></body></html>`;
const page = (body = PAGE, init: ResponseInit = {}) => new Response(body, { status: 200, headers: [
  ['content-type', 'text/html; charset=UTF-8'], ['set-cookie', 'XSRF-TOKEN=synthetic-cookie; path=/; samesite=lax'],
  ['set-cookie', 'eightd_session=synthetic-session; path=/; httponly']], ...init });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
const fetcherOf = (...replies: Response[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const next of replies) fetcher.mockResolvedValueOnce(next);
  return fetcher;
};

describe('Fits Cargo numbers', () => {
  it('takes the carrier’s names, and claims no shape', () => {
    for (const name of ['Fits Cargo', 'EightD', 'Fits Air Cargo', 'Fits Air']) expect(carrierIdFromName(name), name).toBe('fits-cargo');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('fits-cargo');
  });

  it('takes its own air waybills with a valid check digit, written as the page’s example', () => {
    expect(normalizeFitsCargoNumber(' 319 1234 5675 ')).toBe(NUMBER);
    expect(normalizeFitsCargoNumber('31912345675')).toBe(NUMBER);
    for (const number of ['319-12345676', '176-12345675', '319-1234567', 'FITS12345675', `${NUMBER},${UNKNOWN}`]) {
      expect(() => normalizeFitsCargoNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Fits Cargo tracking lookup', () => {
  it('opens the page for its token and cookies, then posts the waybill as its script does', async () => {
    const fetcher = fetcherOf(page(), reply(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new FitsCargoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch('31912345675', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [pageUrl, pageInit] = fetcher.mock.calls[0]!;
    expect(String(pageUrl)).toBe(FITS_CARGO_PAGE);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(FITS_CARGO_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/json', 'X-CSRF-TOKEN': TOKEN, Cookie: 'XSRF-TOKEN=synthetic-cookie; eightd_session=synthetic-session',
      'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ awbNo: NUMBER });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fits-cargo', step: 'direct', outcome: 'ok' }));
  });

  it('reads the script’s layout on the rows’ wall clocks, newest first, staged by the shared wording rules', () => {
    const result = parseFitsCargo(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered to consignee', last_update: null, last_update_local: '2026-05-13T14:30:00',
      expected_delivery: null, weight_kg: 125.5 });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-05-13T14:30:00', 'MLE', 'Delivered to consignee', 'delivered'],
      ['2026-05-12T10:20:00', 'MLE', 'Arrived at destination airport', 'in_transit'],
      ['2026-05-12T08:05:00', 'CMB', 'Departed on flight 8D 821', 'in_transit'],
      ['2026-05-11T16:40:00', 'CMB', 'Received from shipper', undefined],
      ['2026-05-11T09:15:00', 'CMB', 'Shipment booked', undefined],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
  });

  it('keeps a row without a date after the dated ones, and reads minutes without seconds', () => {
    const result = parseFitsCargo(changed((r) => {
      r.booking!.actual_gross_weight = null;
      r.trackingHistory = [{ date: null, note: 'Awaiting flight', current_location: 'CMB' }, { date: '2026-05-11 09:15', note: 'Shipment booked' }];
    }), NUMBER);
    expect(result.events).toEqual([{ local_time: '2026-05-11T09:15:00', description: 'Shipment booked' },
      { location: 'CMB', description: 'Awaiting flight' }]);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Shipment booked' });
    expect(result).not.toHaveProperty('current_stage');
    expect(result).not.toHaveProperty('weight_kg');
  });

  it('never reads the unfetchable answer as not found, and reads anything else as a failure', async () => {
    expect(() => parseFitsCargo(changed((r) => { r.trackingHistory = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFitsCargo({ booking: null, trackingHistory: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFitsCargo(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFitsCargo({ booking: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFitsCargo(changed((r) => { r.trackingHistory[0]!.date = '2026-02-30 09:15:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFitsCargo(changed((r) => { r.trackingHistory[0]!.note = { text: 'x' }; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (...replies: Response[]) => new FitsCargoTracker({ fetcher: fetcherOf(...replies) }).fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(page(), reply(raw('not-found'), { status: 404 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(page(), reply('<html>Not Found</html>', { status: 404 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(page(), reply('{"message":"Not Found"}', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(page(), reply('{"message":"CSRF token mismatch."}', { status: 419 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(page(), reply('{"message":"The awb no field is required."}', { status: 422 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(page(), reply('', { status: 429, headers: { 'retry-after': '7' } }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(page(), reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(page('<html><title>Just a moment...</title><div id="cf-turnstile"></div></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(page('<html>maintenance</html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(page('', { status: 302, headers: { location: '/' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('retries only an attempt that fails to reach the tracker, with a fresh page', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(reply(raw('delivered')));
    await expect(new FitsCargoTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(3);
    const unable = fetcherOf(page(), reply(raw('not-found'), { status: 404 }));
    await expect(new FitsCargoTracker({ fetcher: unable }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(unable).toHaveBeenCalledTimes(2);
  });

  it('refuses what is no Fits Cargo waybill without a request, and recognizes by the same lookup', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FitsCargoTracker({ fetcher }).fetch('319-1234')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'fits-cargo', steps: ['direct', 'retry'], recordsSteps: true });
    const known = fetcherOf(page(), reply(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('holds no wording of its own', () => {
    expect(FITS_CARGO_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(fitsCargoStage('Delivered to consignee')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(fitsCargoStage('Shipment booked')).toBeNull();
  });
});
