import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';
import { LtexpTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { ltexpJson, ltexpLookupUrl, normalizeLtexpNumber, parseLtexp } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which delivered.json answers.
const [DELIVERED] = numbers.records.map(({ number }) => number) as [string];
const UNKNOWN = 'LTEXP0000000000YQ';
const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
type Reply = Record<string, unknown> & { cpInfo: Row[] };
const fixture = (name: string) => JSON.parse(raw(name)) as Reply;
const edited = (edit: (reply: Reply) => void) => { const reply = fixture('delivered.json'); edit(reply); return reply; };
const response = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('Letian Express numbers', () => {
  it('takes its names', () => {
    for (const name of ['Ltexp', 'Letian Express', '乐天国际速递', '乐天速递']) expect(carrierIdFromName(name), name).toBe('ltexp');
  });

  it('claims LTEXP, ten digits and YQ whole, and nothing shorter, longer or under another prefix', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'ltexp', confidence: 'high' });
    for (const number of [DELIVERED.slice(0, -1), `${DELIVERED}0`, `LTEXQ${DELIVERED.slice(5)}`, `X${DELIVERED}`]) {
      const match = detectCarrierMatch(number);
      expect(match.carrier, number).not.toBe('ltexp');
      expect(match.candidates ?? [], number).not.toContain('ltexp');
    }
  });
});

describe('Letian Express guest adapter', () => {
  it('asks the tracking box\'s lookup with no session or captcha, on the host\'s fetcher', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const result = await new LtexpTracker({ fetcher, userAgent: 'SyntheticHost/1' }).fetch(` ${DELIVERED.toLowerCase()} `, { budgetMs: 5000 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(ltexpLookupUrl(DELIVERED));
    expect(url).toBe(`https://www.ltexp.com.cn/PostalTrack.ashx?method=GetCanadaPost&number=${DELIVERED}`);
    expect(init).toMatchObject({ redirect: 'manual',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: 'https://www.ltexp.com.cn/', 'User-Agent': 'SyntheticHost/1' } });
    expect(init!.method ?? 'GET').toBe('GET');
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    // The host's fetcher reads the tracker through a dispatcher that trusts its expired certificate.
    expect((init as { dispatcher?: unknown }).dispatcher).toBeDefined();
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-01-20T19:32:00' });
  });

  it('keeps wall clocks and places, in English, without ZIP codes or the references', () => {
    const result = parseLtexp(fixture('delivered.json'), DELIVERED);
    expect(result.events!.map(event => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-01-20T19:32:00', 'Delivered', 'MODESTO, CA', 'delivered'],
      ['2026-01-20T10:40:00', 'Out for delivery', 'MODESTO, CA', 'out_for_delivery'],
      ['2026-01-20T03:07:00', 'In transit', 'SACRAMENTO CA DISTRIBUTION CEN', 'in_transit'],
      ['2026-01-18T12:55:00', 'In transit', undefined, 'in_transit'],
      ['2026-01-18T09:55:00', 'In transit', undefined, 'in_transit'],
      ['2026-01-18T09:54:00', 'In transit', undefined, 'in_transit'],
      ['2026-01-18T07:04:00', 'In transit', 'LOS ANGELES CA DISTRIBUTION CE', 'in_transit'],
      ['2026-01-18T01:39:00', 'In transit', 'LOS ANGELES CA DISTRIBUTION CE', 'in_transit'],
      ['2026-01-17T15:25:00', 'In transit', 'LOS ANGELES CA DISTRIBUTION CE', 'in_transit'],
      ['2026-01-14T01:40:23', 'Arrived in the destination country, in customs inspection or transfer', 'COMMERCE, CA', 'in_transit'],
      ['2025-12-29T15:47:38', 'Parcel left the origin', 'SHANGHAI', 'in_transit'],
      ['2025-12-28T15:42:28', 'Parcel arrived at the airport, awaiting departure', 'SHANGHAI', 'in_transit'],
      ['2025-12-27T21:38:17', 'Parcel left the sorting centre', 'SHANGHAI', 'in_transit'],
      ['2025-12-27T13:15:16', 'Parcel received', 'SHANGHAI', 'accepted'],
      ['2025-12-25T10:57:59', 'Parcel information received', 'SHANGHAI', 'registered'],
      ['2025-12-24T21:57:59', 'Order received, awaiting collection', 'US', 'registered'],
    ]);
    expect(result.events!.every(event => event.local_time && !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/REFERENCE|100000001|95354|TOOEXP/);
  });

  it('gives the delivering network\'s number, and no other text in its place', () => {
    const onward = (channel: unknown) => parseLtexp(edited(reply => { reply.channel_hawbcode = channel; }), DELIVERED).delivery_tracking_number;
    expect(onward(' 9400 0000 0000 0000 0000 00 ')).toBe('9400000000000000000000');
    for (const channel of [DELIVERED, 'CHANNEL-REFERENCE', '12345', '', null, undefined, 9400000000]) {
      expect(onward(channel), String(channel)).toBeUndefined();
    }
    // The shop's own number of the order, repeated in the partner's place.
    const repeated = parseLtexp(edited(reply => { reply.shipper_hawbcode = 'sm 0000000001'; reply.channel_hawbcode = 'SM0000000001'; }), DELIVERED);
    expect(repeated).not.toHaveProperty('delivery_tracking_number');
  });

  it('drops a row repeated whole, and reads an unknown wording by the shared rules or not at all', () => {
    const repeated = parseLtexp(edited(reply => { reply.cpInfo.splice(1, 0, { ...reply.cpInfo[1]! }); }), DELIVERED);
    expect(repeated.events).toHaveLength(16);
    const odd = parseLtexp(edited(reply => {
      reply.cpInfo.unshift({ ...reply.cpInfo[0]!, track_occur_date: '2026-01-22 08:00:00', track_description: '某某事项' },
        { ...reply.cpInfo[0]!, track_occur_date: '2026-01-21 08:00:00', track_description: '某某退件',
          track_description_en: 'Returned to sender', track_code: 'RT' });
    }), DELIVERED);
    expect(odd.events![0]).toMatchObject({ local_time: '2026-01-22T08:00:00', description: '某某事项' });
    expect(odd.events![0]!.stage).toBeUndefined();
    expect(odd.events![1]).toMatchObject({ description: 'Returned to sender', provider_code: 'RT', stage: 'returned',
      stage_source: expect.stringMatching(/^wording:/) });
  });

  it('reports an unknown waybill as not found and requires the whole waybill', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found.json')));
    await expect(new LtexpTracker({ fetcher }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseLtexp(edited(reply => { reply.server_hawbcode = UNKNOWN; }), DELIVERED))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLtexp(edited(reply => { delete reply.server_hawbcode; }), DELIVERED))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    for (const reply of [edited(reply => { reply.cpInfo[3]!.track_occur_date = '2026-01-18 24:00:00'; }),
      edited(reply => { reply.cpInfo[3]!.track_occur_date = '2026-01-18T12:55:00+08:00'; }),
      edited(reply => { reply.cpInfo[3]!.track_description = 42; }),
      edited(reply => { (reply as Record<string, unknown>).cpInfo = {}; }), [], 'ok']) {
      expect(() => parseLtexp(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const number of ['12345', 'LTEXPYQ', '1'.repeat(41)]) {
      expect(() => normalizeLtexpNumber(number)).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('never reads another refusal, an empty history, a page or a block as not found', async () => {
    const notFound = JSON.parse(raw('not-found.json')) as Record<string, unknown>;
    for (const reply of [{ ...notFound, cnmessage: '系统繁忙' }, { ...notFound, order_id: 1 }, { success: 0 }, { ...notFound, extra: 1 }]) {
      expect(() => parseLtexp(reply, DELIVERED)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const empty of [[], null]) {
      expect(() => parseLtexp(edited(reply => { (reply as Record<string, unknown>).cpInfo = empty; }), DELIVERED))
        .toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    }
    expect(() => ltexpJson('<html><title>Just a moment...</title></html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => ltexpJson('<html><body>Server Error in \'/\' Application.</body></html>')).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => ltexpJson('{"cpInfo":')).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const [status, kind] of [[403, 'challenge'], [404, 'transport'], [302, 'transport'], [429, 'rate_limited']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response('<html></html>', status));
      await expect(new LtexpTracker({ fetcher }).fetch(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it('sends a read that failed to reach the tracker once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(response(raw('delivered.json')));
    await expect(new LtexpTracker({ fetcher }).fetch(DELIVERED, { budgetMs: 5000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('answers each wording of its map, in Chinese and in the English shown', () => {
    for (const entry of statuses.entries) {
      for (const wording of [entry.wording, entry.english]) {
        expect(statusMapAnswer({ carrier: 'ltexp', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: entry.stage });
      }
    }
    expect(statusMapAnswer({ carrier: 'ltexp', providerCode: null, description: '某某事项' })).toEqual({ kind: 'unknown' });
  });

  it('tracks through the facade, which places the wall clocks it can', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered.json')));
    const tracked = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'ltexp', number: DELIVERED });
    expect(tracked.source).toBe('ltexp');
    expect(tracked.result.status).toBe('delivered');
    const events = tracked.result.events ?? [];
    expect(events.every(event => event.local_time && (!event.time || event.time_zone_basis))).toBe(true);
    expect(events.find(event => event.location === 'SHANGHAI')).toMatchObject({ time_zone: 'Asia/Shanghai' });
  });
});
