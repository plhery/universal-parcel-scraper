import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, POSTAPLUS_LOOKUP, postaPlusBody, PostaPlusTracker } from './adapter.js';
import { normalizePostaPlusNumber, parsePostaPlusReply } from './parser.js';
import { postaPlusStage, statusMap } from './status.js';

// The public sample on TrackShip's PostaPlus page, and an archived sample the tracker no longer holds.
const NUMBER = '100074043561';
const UNKNOWN = '100029524106';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Scan = Record<string, unknown>;
interface Reply { response: string; responseResult: { shipmentNo: string; dt: Scan[] | null; responseMessage?: string }[] }
const changed = (change: (reply: Reply) => void) => { const reply = JSON.parse(raw('found')) as Reply; change(reply); return JSON.stringify(reply); };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });

describe('PostaPlus numbers', () => {
  it('takes the company’s names and refuses what is no tracking number', () => {
    for (const name of ['PostaPlus', 'Posta Plus', 'Postaplus']) expect(carrierIdFromName(name), name).toBe('postaplus');
    expect(normalizePostaPlusNumber(' 1000 7404 3561 ')).toBe(NUMBER);
    for (const number of ['1', 'PPLUS', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(31)]) {
      expect(() => normalizePostaPlusNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('PostaPlus tracking lookup', () => {
  it('posts the waybill alone as the home page does, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new PostaPlusTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${NUMBER} `, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(POSTAPLUS_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: postaPlusBody(NUMBER),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/json' } });
    expect(JSON.parse(postaPlusBody(NUMBER))).toEqual([{ ShipmentNo: NUMBER }]);
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'postaplus', step: 'direct', outcome: 'ok' }));
  });

  it('reads the scans newest first, at the instants the tracker gives on UTC, staged by their codes', () => {
    const result = parsePostaPlusReply(raw('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Successfully Delivered', last_update: '2023-01-07T13:25:12.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map(({ time, provider_code: code, location, stage }) => [time, code, location, stage ?? null])).toEqual([
      ['2023-01-07T13:25:12.000Z', 'LMA012', 'KUWAIT', 'delivered'],
      ['2023-01-07T12:18:51.000Z', 'wc', 'KUWAIT', null],
      ['2023-01-07T11:46:02.000Z', 'INTL-SHPT-SIB', 'KUWAIT', null],
      ['2023-01-07T11:27:36.000Z', 'INTL-SHPT-LR', 'KUWAIT', 'in_transit'],
      ['2023-01-07T11:27:24.000Z', 'INTL-SHPT-FA', 'KUWAIT', 'in_transit'],
      ['2023-01-05T17:41:22.000Z', 'INTL-SHPT-SFOS', 'KUWAIT', 'in_transit'],
      ['2023-01-05T16:51:41.000Z', 'SHP-RWTUPF', 'Dubai', null],
      ['2023-01-05T16:51:41.000Z', 'INT-AS', 'Dubai', 'in_transit'],
      ['2023-01-05T16:51:41.000Z', 'FMA002', 'Dubai', null],
      ['2023-01-05T16:19:55.000Z', 'PU', 'Dubai', 'accepted'],
      ['2023-01-05T15:46:08.000Z', 'New-test', 'Dubai', 'registered'],
    ]);
    expect(result.events!.every((event) => !event.local_time)).toBe(true);
    expect(result.signed_by).toBe('Example Recipient');
    expect(viewerText(result)).not.toContain('Example Recipient');
    // The other notes are not read.
    expect(JSON.stringify(result)).not.toContain('Arrival Date');
    // Scans out of order come back newest first; a repeated scan comes back once.
    const oldest = changed((reply) => { const dt = reply.responseResult[0]!.dt!; dt.reverse(); dt.push(dt.at(-1)!); });
    expect(parsePostaPlusReply(oldest, NUMBER).events!.map((event) => event.time)).toEqual(result.events!.map((event) => event.time));
  });

  it('keeps a delivery’s wording without the signer’s name the details page appends', () => {
    const named = changed((reply) => { reply.responseResult[0]!.dt![0]!.eventName = 'Delivered To Customer (Example Recipient)'; reply.responseResult[0]!.dt![0]!.event = 'ZZ1'; });
    expect(parsePostaPlusReply(named, NUMBER)).toMatchObject({ last_status_text: 'Delivered To Customer', current_stage: 'delivered', signed_by: 'Example Recipient' });
    const bare = changed((reply) => { Object.assign(reply.responseResult[0]!.dt![0]!, { eventName: 'Delivered To Customer (Another Person)', event: 'ZZ1', note: '' }); });
    expect(parsePostaPlusReply(bare, NUMBER)).toMatchObject({ last_status_text: 'Delivered To Customer', signed_by: 'Another Person' });
    // The place of the signature can follow the name on its line.
    const placed = changed((reply) => { reply.responseResult[0]!.dt![0]!.note = 'POD Name: Third Person Longitude:46.0000000 Latitude: 24.0000000'; });
    expect(parsePostaPlusReply(placed, NUMBER).signed_by).toBe('Third Person');
    for (const nobody of ['--', '12345', 'null', 'Customer']) {
      const reply = changed((value) => { value.responseResult[0]!.dt![0]!.note = `POD Name: ${nobody}`; });
      expect(parsePostaPlusReply(reply, NUMBER), nobody).not.toHaveProperty('signed_by');
    }
    const other = changed((reply) => { reply.responseResult[0]!.dt![0]!.eventName = 'Shipment Held (Customs)'; reply.responseResult[0]!.dt![0]!.event = 'ZZ2'; });
    expect(parsePostaPlusReply(other, NUMBER)).toMatchObject({ last_status_text: 'Shipment Held (Customs)' });
    expect(parsePostaPlusReply(other, NUMBER)).not.toHaveProperty('signed_by');
  });

  it('reads only the tracker’s own answer for the waybill asked', () => {
    expect(() => parsePostaPlusReply(raw('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostaPlusReply(changed((reply) => { reply.responseResult.push(reply.responseResult[0]!); }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostaPlusReply(changed((reply) => { reply.responseResult[0]!.dt = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePostaPlusReply(changed((reply) => { reply.responseResult[0]!.dt![0]!.dateTime = '13/7/2023 4:25:12 PM'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaPlusReply(changed((reply) => { reply.responseResult[0]!.dt![0] = 'scan' as never; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads only NO DATA FOUND as not found, anything else as a failure', async () => {
    expect(() => parsePostaPlusReply(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePostaPlusReply(JSON.stringify({ response: 'FAILED', responseMessage: 'Server error', responseResult: [] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePostaPlusReply('<html>maintenance</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostaPlusReply('{}', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new PostaPlusTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('{"message":"An error has occurred."}', { status: 500 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Request Rejected</title></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new PostaPlusTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new PostaPlusTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
    const fetcher = vi.fn<typeof fetch>();
    await expect(new PostaPlusTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes by the same lookup, and maps codes before wordings', async () => {
    expect(adapter({ fetcher: vi.fn<typeof fetch>(), recorder: NOOP_RECORDER } as never))
      .toMatchObject({ id: 'postaplus', steps: ['direct', 'retry'], recordsSteps: true });
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(postaPlusStage('lma012', 'anything')).toBe('delivered');
    expect(postaPlusStage(null, 'Shipment Out for Delivery')).toBe('out_for_delivery');
    expect(postaPlusStage('WC', 'WC Scan')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(expect.arrayContaining(['WC', 'INTL-SHPT-SIB', 'FMA002', 'SHP-RWTUPF']));
  });
});
