import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { fourSeasonsJigsawAnswer, parseFourSeasonsReply } from './parser.js';

// The synthetic reply's numbers: the parcel's own, its line's and the shipper's order number.
const SAMPLE = 'FSZZ2024000017';
const LINE = 'ZZ0000000017';
const ORDER = 'ORDER-EXAMPLE-1';

type Node = { nodeTime: string | null; node: string | null };
type Parcel = Record<string, unknown> & { trackNodes: Node[] };
type Reply = { code: string; msg?: string; content: Parcel[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(raw(name)) as Reply;
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = fixture('found');
  change(reply.content[0]!);
  return JSON.stringify(reply);
};
const json = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { 'Content-Type': 'application/json;charset=UTF-8', ...headers } });
// The tracking page, which opens a session, then the lookup's replies in turn, the last repeated, each with the URL
// asked, as fetch gives it and the cookie jar reads it.
const tracker = (...answers: [string, Record<string, string>?][]) => vi.fn<typeof fetch>(async (url, init) => {
  const [body, headers] = init?.method === 'GET' ? ['<html></html>', { 'Set-Cookie': 'JSESSIONID=PAGE1; Path=/; HttpOnly' }]
    : answers.length > 1 ? answers.shift()! : answers[0]!;
  const response = json(body, headers);
  Object.defineProperty(response, 'url', { value: String(url) });
  return response;
});
const posts = (fetcher: ReturnType<typeof tracker>) => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const form = (init: RequestInit | undefined) => Object.fromEntries(new URLSearchParams(String(init?.body)));
const cookie = (init: RequestInit | undefined) => new Headers(init?.headers).get('cookie');

describe('Four Seasons Fly numbers', () => {
  it('offers the carrier, and has it asked, for SJS, two letters, ten digits and YQ, and for no other layout', () => {
    expect(detectCarrierMatch('SJSEE7391582046YQ')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['four-seasons-fly'] });
    expect(recognitionAskedCarriers('SJSEE7391582046YQ')).toContain('four-seasons-fly');
    for (const other of ['SJSE7391582046YQ', 'SJSEE739158204YQ', 'SJSEE73915820461YQ', 'SJSEE7391582046Y', 'MGREE7391582046YQ', SAMPLE]) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('four-seasons-fly');
    }
  });
});

describe('Four Seasons Fly HTTP adapter', () => {
  it('posts the number alone, as the tracking page does, and reads the parcel’s scans newest first', async () => {
    const fetcher = tracker([raw('found')]);
    const result = await carrier(fetcher).track({ number: ` ${SAMPLE.toLowerCase()} ` });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([[PAGE, 'GET'], [LOOKUP, 'POST']]);
    const [, init] = fetcher.mock.calls[1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(cookie(init)).toBe('JSESSIONID=PAGE1');
    expect(form(init)).toEqual({ transportNo: SAMPLE, drawRand: '' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2024-03-20T11:05:00', destination_country: 'AZ',
      delivery_tracking_number: LINE });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2024-03-20T11:05:00', 'Delivered', 'delivered'],
      ['2024-03-18T08:30:00', 'Arrived at destination country', 'in_transit'],
      ['2024-03-15T22:10:00', 'Departed from Shenzhen', 'in_transit'],
      ['2024-03-14T16:42:05', 'Picked up', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    // The shipper's order number identifies the parcel and is not kept.
    expect(JSON.stringify(result)).not.toContain('EXAMPLE-1');
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('sends the jigsaw’s position back in the same session when the server asks for it, and stops after two answers', async () => {
    const fetcher = tracker([raw('jigsaw'), { 'Set-Cookie': 'JSESSIONID=SESSION1; Path=/; HttpOnly' }], [raw('jigsaw-drawn')], [raw('found')]);
    await expect(carrier(fetcher).track({ number: SAMPLE })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(posts(fetcher).map(([, init]) => [form(init).drawRand, cookie(init)])).toEqual([
      ['', 'JSESSIONID=PAGE1'], ['null_null', 'JSESSIONID=SESSION1'], ['81_33', 'JSESSIONID=SESSION1'],
    ]);

    const refused = tracker([raw('jigsaw')], [raw('jigsaw-drawn')]);
    await expect(carrier(refused).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_refused' });
    expect(posts(refused)).toHaveLength(3);
    expect(fourSeasonsJigsawAnswer(raw('jigsaw-drawn'))).toBe('81_33');
    expect(fourSeasonsJigsawAnswer('{"code":"-1","msg":"<b>"}')).toBeNull();
    expect(fourSeasonsJigsawAnswer(raw('found'))).toBeNull();
  });

  it('lets the newest staged scan say more than "collected" or "in transit", and the code stand for a delivery', () => {
    const outForDelivery = changed((parcel) => {
      parcel.status = 'TRANSPORTING';
      parcel.trackNodes = [{ nodeTime: '2024-03-19 08:00:00', node: 'Out for delivery' }, ...parcel.trackNodes.slice(1)];
    });
    expect(parseFourSeasonsReply(outForDelivery, SAMPLE)).toMatchObject({ current_stage: 'out_for_delivery' });
    const unstaged = changed((parcel) => {
      parcel.status = 'STORED';
      parcel.trackNodes = [{ nodeTime: '2024-03-14 16:42:05', node: 'Example notice' }];
    });
    expect(parseFourSeasonsReply(unstaged, SAMPLE)).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    // A parcel listed without its scans keeps its newest one, or its code alone.
    const nearest = changed((parcel) => { parcel.status = 'TRANSPORTING'; parcel.trackNodes = []; });
    expect(parseFourSeasonsReply(nearest, SAMPLE).events).toEqual([expect.objectContaining({ local_time: '2024-03-20T11:05:00', description: 'Delivered' })]);
    const bare = changed((parcel) => { parcel.status = 'TRANSPORTING'; parcel.trackNodes = []; parcel.nearestNodeTime = null; });
    expect(parseFourSeasonsReply(bare, SAMPLE)).toMatchObject({ current_stage: 'in_transit', summary_only: true, events: [] });
    const nothing = changed((parcel) => { parcel.status = 'EXAMPLE'; parcel.trackNodes = []; parcel.nearestNodeTime = null; });
    expect(() => parseFourSeasonsReply(nothing, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads the line’s data row after the city it was written in as registered, by its map', () => {
    const registered = changed((parcel) => {
      parcel.status = 'TRANSPORTING';
      parcel.trackNodes = [{ nodeTime: '2024-03-14 10:00:00', node: 'Example City, Shipping information received' }];
    });
    expect(parseFourSeasonsReply(registered, SAMPLE)).toMatchObject({ current_stage: 'registered', current_stage_source: 'carrier_map',
      events: [expect.objectContaining({ stage: 'registered', stage_source: 'carrier_map' })] });
    for (const wording of ['Shenzhen, Shipping information received', 'Example City, Shipping information received']) {
      expect(statusMapAnswer({ carrier: 'four-seasons-fly', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'registered' });
    }
    expect(statusMapAnswer({ carrier: 'four-seasons-fly', providerCode: 'ERROR_TRACKING', description: '查询不到' }).kind).toBe('intentional_gap');
  });

  it('answers for the parcel’s own number, its line’s or the shipper’s order number, and names the line’s carrier only on a high-confidence rule', () => {
    expect(parseFourSeasonsReply(raw('found'), LINE)).not.toHaveProperty('delivery_tracking_number');
    expect(parseFourSeasonsReply(raw('found'), ORDER)).toMatchObject({ current_stage: 'delivered' });
    expect(parseFourSeasonsReply(changed((parcel) => { parcel.frtTrackNumber = 'ZS00000000501'; }), SAMPLE))
      .toMatchObject({ delivery_carrier: 'china-post', delivery_tracking_number: 'ZS00000000501' });
    expect(parseFourSeasonsReply(changed((parcel) => { parcel.destinationCountry = '阿塞拜疆'; }), SAMPLE))
      .toMatchObject({ destination_country_name: '阿塞拜疆' });
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    expect(() => parseFourSeasonsReply(raw('not-found'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFourSeasonsReply(raw('found'), 'FSZZ2024000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFourSeasonsReply('{"code":"1","msg":"error"}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFourSeasonsReply(raw('jigsaw'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseFourSeasonsReply('<html>captcha</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseFourSeasonsReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFourSeasonsReply('{"code":"0","content":[]}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFourSeasonsReply(changed((parcel) => { parcel.trackNodes[0]!.nodeTime = '2024-02-30 10:00:00'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(tracker([raw('not-found')])).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEF' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'FS/2024/17' })).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [status, kind] of [[404, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }))).track({ number: SAMPLE }))
        .rejects.toMatchObject({ kind });
    }
    // Without a session the lookup redirects to the site's error page.
    const lost = vi.fn<typeof fetch>(async (_url, init) => init?.method === 'GET' ? new Response('<html></html>')
      : new Response('', { status: 302, headers: { Location: '/500' } }));
    await expect(carrier(lost).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'transport', status: 302 });
  });
});
