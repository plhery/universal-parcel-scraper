import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SOMALI_POST_API, somaliPostLookupUrl, SomaliPostTracker } from './adapter.js';
import { normalizeSomaliPostNumber, parseSomaliPost } from './parser.js';
import { somaliPostMappedStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'CP000000005DE';
const CUSTOMS = 'LX000000005CN';
type Row = Record<string, unknown>;
interface Reply { trackingId: unknown; status?: unknown; stateCode?: unknown; history?: Row[] | null; [key: string]: unknown }
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const payload = (name: string): Reply => JSON.parse(text(name)) as Reply;
const edited = (name: string, change: (reply: Reply, rows: Row[]) => void): Reply => {
  const reply = payload(name);
  change(reply, reply.history!);
  return reply;
};
const PRE_ARRIVAL = payload('pre-arrival');
const PUBLIC = String(PRE_ARRIVAL.trackingId);
const reply = (body: string, status = 200, type = 'application/json') => new Response(body, { status, headers: { 'Content-Type': type } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHECK = '<!DOCTYPE html><html><head><title>Vercel Security Checkpoint</title></head><body></body></html>';

describe('Somali Post tracking adapter', () => {
  it('asks the tracking page’s lookup for the whole code once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('inbound-delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SomaliPostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cp 000 000 005 de ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${SOMALI_POST_API}${DELIVERED}`);
    expect(somaliPostLookupUrl(DELIVERED)).toBe('https://www.posta.so/api/track/CP000000005DE');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', Referer: 'https://www.posta.so/track', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('body');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'somali-post', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads mail from abroad delivered in Somalia, newest first, on the instants the reply gives', () => {
    const result = parseSomaliPost(payload('inbound-delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Final delivery', last_update: '2026-10-12T10:20:00Z', expected_delivery: null, destination_country: 'SO' });
    expect(result).not.toHaveProperty('last_update_local');
    // The repeated scan is kept once; the code's explanation is a gloss, not news of the item.
    expect(result.events!.map((event) => [event.time, event.location, event.description, event.provider_code, event.stage])).toEqual([
      ['2026-10-12T10:20:00Z', 'SAMPLE DELIVERY OFFICE', 'Final delivery', 'EMI', 'delivered'],
      ['2026-10-11T08:00:00Z', 'SAMPLE DELIVERY OFFICE', 'Arrival at delivery office', 'EMG', 'in_transit'],
      ['2026-10-10T09:45:00Z', 'MOGADISHU', 'Item returned from customs (import)', 'EDC', 'in_transit'],
      ['2026-10-09T07:10:00Z', 'MOGADISHU', 'Item presented to import customs', 'EDB', 'customs'],
      ['2026-10-09T06:30:00Z', 'MOGADISHU', 'Arrival at inward office of exchange', 'EMD', 'in_transit'],
      ['2026-10-03T21:05:00Z', 'SAMPLE EXCHANGE OFFICE', 'Departure from outward office of exchange', 'EMC', 'in_transit'],
      ['2026-10-02T03:40:00Z', 'SAMPLE EXCHANGE OFFICE', 'Arrival at outward office of exchange', 'EMB', 'in_transit'],
      ['2026-10-01T08:12:00Z', 'SAMPLE OFFICE', 'Posting/collection', 'EMA', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/postal operator received|delivered to the recipient/);
  });

  it('keeps the wall clocks of a reply that names no zone, and reads customs', async () => {
    const result = await carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('customs')))).track({ number: CUSTOMS });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Held by import customs',
      last_update: null, last_update_local: '2026-11-20T14:05:00', destination_country: 'SO' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-11-20T14:05:00', 'EME', 'customs'], ['2026-11-20T11:30:00', 'EDB', 'customs'], ['2026-11-20T09:02:00', 'EMD', 'in_transit']]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('reads names, codes, clocks and the overall state the way the page does', () => {
    // A row without a name takes its code's; an unknown code falls to the wording rules or none.
    const named = parseSomaliPost(edited('customs', (_reply, rows) => { rows[0]!.status = null; }), CUSTOMS);
    expect(named.events![0]).toMatchObject({ description: 'Held by import customs', provider_code: 'EME', stage: 'customs' });
    const unknown = parseSomaliPost(edited('customs', (_reply, rows) => { rows[0] = { ...rows[0], code: 'ZZZ', status: 'Sample event' }; }), CUSTOMS);
    expect(unknown.events![0]).toEqual({ local_time: '2026-11-20T14:05:00', location: 'MOGADISHU', description: 'Sample event', provider_code: 'ZZZ' });
    expect(unknown).toMatchObject({ current_stage: 'customs', last_status_text: 'Sample event' });
    const worded = parseSomaliPost(edited('customs', (_reply, rows) => { rows[0] = { ...rows[0], code: 'ZZZ', status: 'Item delivered' }; }), CUSTOMS);
    expect(worded.events![0]).toMatchObject({ stage: 'delivered', stage_source: expect.stringMatching(/^wording:/) });
    // Offsets become instants; a clock to the minute or with a fraction keeps its second.
    const clocks = parseSomaliPost(edited('customs', (_reply, rows) => {
      rows[0]!.timestamp = '2026-11-20T17:05:00+03:00';
      rows[1]!.timestamp = '2026-11-20T11:30';
      rows[2]!.timestamp = '2026-11-20T09:02:00.1234567';
    }), CUSTOMS);
    expect(clocks.events!.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-20T14:05:00Z', '2026-11-20T11:30:00', '2026-11-20T09:02:00']);
    // Scans without a stage leave the item's state to `stateCode`; no state and no stage is unknown.
    const unstaged = (stateCode: unknown) => parseSomaliPost(edited('customs', (reply, rows) => {
      reply.stateCode = stateCode;
      rows.forEach((row) => { row.code = 'ZZZ'; row.status = 'Sample event'; });
    }), CUSTOMS);
    expect(unstaged(3)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(unstaged('1')).toMatchObject({ current_stage: 'accepted' });
    expect(unstaged(null)).toMatchObject({ status: 'unknown' });
    expect(unstaged(null)).not.toHaveProperty('current_stage');
    // An empty history of an item the page holds is no history; a destination that is no country code is left out.
    expect(() => parseSomaliPost(edited('customs', (reply) => { reply.history = []; }), CUSTOMS)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(parseSomaliPost(edited('customs', (reply) => { reply.destinationCode = 'Somalia'; }), CUSTOMS)).not.toHaveProperty('destination_country');
  });

  it('reads the reply for a code without scans in Somalia as inconclusive, and binds every reply to its code', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('pre-arrival')))).track({ number: PUBLIC }))
      .rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate', reason: 'portal_not_found' });
    expect(() => parseSomaliPost({ trackingId: DELIVERED, status: 'Not Found', history: [] }, DELIVERED))
      .toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
    expect(() => parseSomaliPost({ ...PRE_ARRIVAL, history: payload('customs').history }, PUBLIC)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parseSomaliPost(payload('customs'), DELIVERED)).toThrow(expect.objectContaining({ name: 'SchemaError', message: expect.stringMatching(/different item/) }));
    for (const broken of [null, [], { history: [] }, { ...payload('customs'), history: {} }, { ...payload('customs'), status: 5 },
      edited('customs', (_reply, rows) => { rows[0]!.timestamp = '20/11/2026 14:05'; }),
      edited('customs', (_reply, rows) => { rows[0]!.timestamp = '2026-02-30T10:00:00'; }),
      edited('customs', (_reply, rows) => { rows[0]!.code = 'E1'; }),
      edited('customs', (_reply, rows) => { rows[0] = { ...rows[0], code: '', status: '' }; }),
      edited('customs', (_reply, rows) => { (rows as unknown[])[0] = 'row'; }),
      edited('customs', (reply) => { reply.history = Array.from({ length: 301 }, () => reply.history![0]!); })]) {
      expect(() => parseSomaliPost(broken, CUSTOMS)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    }
  });

  it('reads the page’s refusals, a bot check and a missing route as their kinds', async () => {
    const track = (response: Response | Error) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => {
      if (response instanceof Error) throw response;
      return response.clone();
    })).track({ number: CUSTOMS });
    await expect(track(reply(JSON.stringify({ error: 'INVALID_S10', message: 'Invalid tracking number.' }), 400))).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(reply(JSON.stringify({ error: 'RATE_LIMIT' }), 429))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(reply(JSON.stringify({ error: 'UPSTREAM_BLOCKED' }), 503))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply(CHECK, 429, 'text/html'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply(CHECK, 200, 'text/html'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('<html>Gateway</html>', 503, 'text/html'))).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    await expect(track(reply('<html></html>', 200, 'text/html'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('', 200))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(reply('Not found', 404, 'text/plain'))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(new Response(null, { status: 307, headers: { Location: '/track' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('retries once after a network failure, within the budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply(text('customs')));
    await expect(new SomaliPostTracker({ fetcher }).fetch(CUSTOMS, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks only about S10 item codes with a right check digit', async () => {
    expect(normalizeSomaliPostNumber(' rr 000 000 005 so ')).toBe('RR000000005SO');
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['RR000000004SO', 'RR00000005SO', '1234567890123', 'X'.repeat(80)]) {
      expect(() => normalizeSomaliPostNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes an item it holds, and leaves a code without scans in Somalia undecided', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('inbound-delivered')))).recognize!(DELIVERED, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, lastActivityAt: '2026-10-12T10:20:00.000Z' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('customs')))).recognize!(CUSTOMS, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, lastActivityAt: null });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('pre-arrival')))).recognize!(PUBLIC, { budgetMs: 3000 }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('RR000000004SO', {})).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps every event code the page names, and records each one', () => {
    const recorded = new Map(statuses.entries.map((entry) => [entry.code, entry.stage]));
    for (const [code, stage] of recorded) {
      expect(somaliPostMappedStage(code), code).toBe(stage);
      expect(statusMapAnswer({ carrier: 'somali-post', providerCode: code, description: 'Sample event' }), code).toEqual({ kind: 'mapped', stage });
    }
    expect(recorded.size).toBe(26);
    expect(statusMap.gaps).toEqual([]);
    expect(statuses.entries.every((entry) => normalizeStatusWording(entry.wording) === normalizeStatusWording(entry.wording.trim()))).toBe(true);
  });
});
