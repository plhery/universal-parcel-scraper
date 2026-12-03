import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, POSTA_UGANDA_API, postaUgandaLookupUrl, PostaUgandaTracker } from './adapter.js';
import { normalizePostaUgandaNumber, parsePostaUganda } from './parser.js';
import { postaUgandaLabel, postaUgandaMappedStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'RR000000005UG';
const PICKUP = 'CP000000005UG';
const UNKNOWN = 'RR000000005SO';
type Row = Record<string, unknown>;
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const payload = (name: string) => JSON.parse(text(name)) as { data: Row | Row[] | null; [key: string]: unknown };
const item = (reply: ReturnType<typeof payload>) => (Array.isArray(reply.data) ? reply.data[0]! : reply.data!) as Row & { details: Row[] };
const edited = (name: string, change: (item: Row & { details: Row[] }, reply: ReturnType<typeof payload>) => void) => {
  const reply = payload(name);
  change(item(reply), reply);
  return reply;
};
const reply = (body: string, status = 200, type = 'application/json') => new Response(body, { status, headers: { 'Content-Type': type } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Posta Uganda tracking adapter', () => {
  it('sends the whole code by PUT to the lookup e-Posta’s Mail Tracking page makes, once, with no session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new PostaUgandaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' rr 000 000 005 ug ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${POSTA_UGANDA_API}${DELIVERED}`);
    expect(postaUgandaLookupUrl(DELIVERED)).toBe('https://api.prod.epostasys.ug/mail/tracking/RR000000005UG');
    expect(init).toMatchObject({ method: 'PUT', redirect: 'manual', headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('body');
    expect(new Headers(init!.headers).has('authorization')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'posta-uganda', step: 'direct', outcome: 'ok' }));
  });

  it('reads the item’s statuses newest first, on the instants the reply gives', () => {
    const result = parsePostaUganda(payload('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Mail item delivered', last_update: '2026-10-09T14:20:00Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    // A repeated scan is kept once, and one without a status is left out, as the page leaves it out.
    expect(result.events!.map((event) => [event.time, event.description, event.provider_code, event.stage])).toEqual([
      ['2026-10-09T14:20:00Z', 'Mail item delivered', 'DELIVERED', 'delivered'],
      ['2026-10-07T08:02:19Z', 'Addressee notified to collect the item', 'INTIMATED', 'ready_for_pickup'],
      ['2026-10-07T07:30:00Z', 'Mail item received at KAMPALA GPO', 'RECEIVED', 'in_transit'],
      ['2026-10-06T04:05:10Z', 'Bag dispatched to KAMPALA GPO', 'TRANSFERRED', 'in_transit'],
      ['2026-10-05T12:40:02Z', 'Mail item added to bag for KAMPALA GPO', 'IN_BAG', 'in_transit'],
      ['2026-10-05T06:12:44.123Z', 'Mail item registered at SAMPLE POST OFFICE', 'NEW_MAIL', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('reads a list of one item, wall clocks, the page’s words for a status and a waiting status', async () => {
    const result = await carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('pickup')))).track({ number: PICKUP });
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', last_status_text: 'Ready For Pick Up',
      last_update: null, last_update_local: '2026-11-21T08:15:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.provider_code, event.stage ?? null])).toEqual([
      ['2026-11-21T08:15:00', 'Ready For Pick Up', 'INTIMATED', 'ready_for_pickup'],
      ['2026-11-20T16:45:30', 'Awaiting processing', 'PENDING', null],
      ['2026-11-20T09:00:00', 'New mail', 'NEW_MAIL', 'accepted'],
    ]);
    // A waiting status keeps the stage before it; an unknown one is read by the shared wording rules.
    const waiting = parsePostaUganda(edited('pickup', (mail) => { mail.details = mail.details.slice(1); }), PICKUP);
    expect(waiting).toMatchObject({ current_stage: 'accepted', last_status_text: 'Awaiting processing' });
    const worded = parsePostaUganda(edited('pickup', (mail) => { mail.details[0] = { ...mail.details[0], status: 'SAMPLE_STATUS', description: 'Item delivered' }; }), PICKUP);
    expect(worded.events![0]).toMatchObject({ provider_code: 'SAMPLE_STATUS', stage: 'delivered', stage_source: expect.stringMatching(/^wording:/) });
    expect(postaUgandaLabel('AWAITING_RECEIVE_FROM_BAG')).toBe('Awaiting receive from bag');
  });

  it('reads “No Details Found” as not found, ordinary mail as untracked, and binds the item to its code', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('not-found'), 404))).track({ number: UNKNOWN.replace('SO', 'UG') }))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('ordinary')))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ name: 'NoHistoryError', message: expect.stringMatching(/ordinary mail/) });
    expect(() => parsePostaUganda(payload('delivered'), PICKUP)).toThrow(expect.objectContaining({ name: 'SchemaError', message: expect.stringMatching(/different item/) }));
    // An item that names no code is bound by the request; two such items are not.
    const unnamed = edited('delivered', (mail) => { delete mail.trackingNumber; });
    expect(parsePostaUganda(unnamed, PICKUP).events).toHaveLength(6);
    expect(() => parsePostaUganda({ ...unnamed, data: [unnamed.data, unnamed.data] }, PICKUP)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    // In a list, the item with the code is read.
    const both = payload('pickup');
    both.data = [item(payload('delivered')), ...(both.data as Row[])];
    expect(parsePostaUganda(both, PICKUP)).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(() => parsePostaUganda(edited('delivered', (mail) => { mail.details = []; }), DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    for (const broken of [null, [], { data: null, message: 'Server error' }, { data: [] }, { data: 'item' },
      edited('delivered', (mail) => { mail.details = {} as unknown as Row[]; }),
      edited('delivered', (mail) => { mail.details[0]!.createdAt = '05/10/2026 09:12'; }),
      edited('delivered', (mail) => { mail.details[0]!.createdAt = '2026-02-30T10:00:00'; }),
      edited('delivered', (mail) => { mail.details[0]!.status = 5; }),
      edited('delivered', (mail) => { mail.details[0]!.status = 'new mail!'; }),
      edited('delivered', (mail) => { (mail.details as unknown[])[0] = 'row'; }),
      edited('delivered', (mail) => { mail.details = Array.from({ length: 301 }, () => mail.details[0]!); })]) {
      expect(() => parsePostaUganda(broken, DELIVERED)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    }
  });

  it('reads a rate limit, a bot check, a missing route and a changed reply as their kinds', async () => {
    const track = (body: string, status = 200, type = 'application/json') =>
      carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, status, type))).track({ number: DELIVERED });
    await expect(track('', 429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track('<html><head><title>Just a moment...</title></head></html>', 200, 'text/html')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('<html>Not Found</html>', 404, 'text/html')).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(text('delivered'), 404)).rejects.toMatchObject({ kind: 'schema' });
    await expect(track('<html></html>', 200, 'text/html')).rejects.toMatchObject({ kind: 'schema' });
    await expect(track('', 200)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track('{}', 500)).rejects.toMatchObject({ status: 500 });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: '/' } }))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ kind: 'transport' });
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply(text('delivered')));
    await expect(new PostaUgandaTracker({ fetcher }).fetch(DELIVERED, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks only about S10 item codes with a right check digit, and recognizes an item it holds', async () => {
    expect(normalizePostaUgandaNumber(' rr 000 000 005 ug ')).toBe(DELIVERED);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['RR000000004UG', 'RR00000005UG', '1234567890123', 'X'.repeat(80)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number, {})).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')))).recognize!(DELIVERED, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, lastActivityAt: '2026-10-09T14:20:00.000Z' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('ordinary')))).recognize!(DELIVERED, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, lastActivityAt: null });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(text('not-found'), 404))).recognize!(DELIVERED, { budgetMs: 3000 }))
      .resolves.toEqual({ known: false });
  });

  it('maps every status it recorded to the stage recorded for it, and says why the rest have none', () => {
    for (const entry of statuses.entries) {
      expect(postaUgandaMappedStage(entry.code) ?? null, entry.code).toBe(entry.stage);
      const answer = statusMapAnswer({ carrier: 'posta-uganda', providerCode: entry.code, description: entry.wording });
      expect(answer.kind, entry.code).toBe(entry.stage ? 'mapped' : 'intentional_gap');
    }
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['PENDING', 'READY']);
  });
});
