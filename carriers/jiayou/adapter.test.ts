import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JIAYOU_CAPTCHA, JIAYOU_PAGE, JIAYOU_SEARCH, jiayouCodeRefused, JiayouTracker, normalizeJiayouNumber,
  parseJiayouReply } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { jiayouStage, statusMap } from './status.js';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DELIVERED = text('delivered.json');
const RETURNED = text('returned.json');
const NB = text('nb-synthetic.json');
const NOT_FOUND = text('not-found.json');
const REFUSED = text('refused.json');
const EXPIRED = text('expired.json');
const PICTURE = readFileSync(new URL('./fixtures/captcha-fzra.jpg', import.meta.url));
const READ_AT = Date.parse('2026-12-01T00:00:00Z');
const numberOf = (body: string) => (JSON.parse(body) as { data: { trackingNo: string }[] }).data[0]!.trackingNo;
// The invented number the tracker's not-found reply answers.
const UNKNOWN = numberOf(NOT_FOUND);
const PUBLIC = numbers.records.filter((record) => record.evidence === 'public_shipment_report').map((record) => record.number);
const SECOND_LAYOUT = numbers.records.find((record) => record.evidence === 'synthetic')!.number;
const reply = (fromDetail: unknown, trackingNo = UNKNOWN) =>
  JSON.stringify({ code: 1, msg: null, data: [{ trackingNo, serviceProviderCode: null, extInfo: null, fromDetail }], success: true });
const row = (pathTime: string, pathLocation: string, pathInfo: string) => ({ pathTime, pathLocation, pathCode: null, pathInfo });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** A tracker that draws a picture per key and answers a search with the accepted code under the latest key. */
function site(options: { body?: string; accepted?: string; picture?: () => Response } = {}) {
  const keys: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    expect(new Headers(init?.headers).get('referer')).toBe(JIAYOU_PAGE);
    expect(init?.method).toBe('GET');
    if (`${target.origin}${target.pathname}` === JIAYOU_CAPTCHA) {
      keys.push(target.searchParams.get('key')!);
      return options.picture?.() ?? new Response(PICTURE, { headers: { 'Content-Type': 'image/jpeg;charset=UTF-8' } });
    }
    if (`${target.origin}${target.pathname}` === JIAYOU_SEARCH) {
      expect(target.searchParams.get('key')).toBe(keys.at(-1));
      expect(target.searchParams.get('trackingNumber')).toBe(UNKNOWN);
      const code = target.searchParams.get('code');
      if (code === 'old0') return new Response(EXPIRED, { status: 500 });
      if (code !== (options.accepted ?? 'fzra')) return new Response(REFUSED);
      return new Response(options.body ?? NOT_FOUND);
    }
    throw new Error(`unexpected request ${target}`);
  });
  return { fetcher, keys, searches: () => fetcher.mock.calls.filter(([url]) => String(url).startsWith(JIAYOU_SEARCH)).length };
}

describe('JiaYou Express', () => {
  it('takes the firm’s names, but not JY Express’s', () => {
    for (const name of ['JiaYou Express', 'JIAYOU EXP', '佳邮国际', 'Jia You International']) expect(carrierIdFromName(name), name).toBe('jiayou');
    expect(carrierIdFromName('JY Express')).not.toBe('jiayou');
  });

  it('names JiaYou for its CAA0 references with AliExpress as an origin, and suggests it first for its second layout', () => {
    expect(PUBLIC.length).toBeGreaterThan(1);
    for (const number of PUBLIC) expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'jiayou', confidence: 'high' });
    expect(detectCarrierMatch(PUBLIC.find((number) => number.startsWith('JY'))!).origins).toEqual(['aliexpress']);
    expect(detectCarrierMatch(SECOND_LAYOUT)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jiayou', 'uniuni'], preferred: ['jiayou'] });
    // Another shipper's CAA0 reference with a U is only suggested for UniUni: every public one was JiaYou's.
    expect(detectCarrierMatch('AB12CAA0U999999990')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['uniuni'] });
    expect(normalizeJiayouNumber(` ${UNKNOWN.toLowerCase()} `)).toBe(UNKNOWN);
    for (const other of ['JY12', 'ABCDEFGHIJ', `${UNKNOWN},${UNKNOWN}`, 'JY/0000000001', '1'.repeat(31)]) {
      expect(() => normalizeJiayouNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads a delivered parcel newest first, each row on its place’s clock or none, with UniUni as the delivery carrier', () => {
    const result = parseJiayouReply(DELIVERED, numberOf(DELIVERED), READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-09-01T14:55:06-04:00', last_update_local: '2026-09-01T14:55:06', expected_delivery: null, delivery_carrier: 'uniuni' });
    expect(result.delivery_tracking_number).toBeUndefined();
    const at = (local: string) => result.events!.find((event) => event.local_time === local && event.location !== undefined)!;
    // A province's clock, Toronto's airport, the warehouse's town in China, and a row naming only Canada.
    expect(at('2026-09-01T14:55:06')).toMatchObject({ time: '2026-09-01T14:55:06-04:00', time_zone: 'America/Toronto', time_zone_basis: 'place', location: 'Cote Saint-Luc QC' });
    expect(at('2026-08-30T15:51:34')).toMatchObject({ time_zone: 'America/Toronto', location: 'Toronto' });
    expect(at('2026-08-26T04:35:50')).toMatchObject({ time: '2026-08-26T04:35:50+08:00', time_zone: 'Asia/Shanghai', location: 'Dongguan' });
    expect(at('2026-08-28T10:06:00')).toEqual({ local_time: '2026-08-28T10:06:00', location: 'Canada',
      description: 'Your parcel has arrived at the destination airport', stage: 'in_transit', stage_source: 'carrier_map' });
    // UniUni's notices name its data center, not a place, and move nothing; so does a booked flight. One is filed with
    // the warehouse's scan, on its clock; the other is UniUni's own, which its tracker dates at this very instant.
    const notices = result.events!.filter((event) => /^Shipping information received/.test(event.description!));
    expect(notices).toHaveLength(2);
    expect(notices.every((event) => !event.location && !event.stage)).toBe(true);
    expect(notices.map((event) => event.time)).toEqual(['2026-08-27T06:35:13Z', '2026-08-25T18:39:13+08:00']);
    expect(result.events!.find((event) => event.description!.startsWith('Your parcel has expected to take off'))!.stage).toBeUndefined();
    expect(result.events!.at(-1)).toMatchObject({ description: 'Parcel data received', stage: 'registered',
      time: '2026-08-24T23:51:53+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' });
  });

  it("reads a partner's notice on the clock that puts it beside JiaYou's own row, else its own wording on UTC", () => {
    const own = 'Shipping information received. Your parcel is on its way to UniUni for delivery to you';
    const copy = own.toLowerCase();
    const nb = 'shipment data generated in NB system';
    const times = (...rows: ReturnType<typeof row>[]) => parseJiayouReply(reply([row('2026-11-09 02:06:13', '', 'Parcel data received'), ...rows]),
      UNKNOWN, READ_AT).events!.slice(0, -1).reverse().map((event) => event.time);
    // Seconds after JiaYou's row: on Toronto's clock, a western province's and UTC. Another copy of it is on China's.
    expect(times(row('2026-11-08 13:06:27', '', copy), row('2026-11-08 11:06:20', '', copy), row('2026-11-09 02:06:13', '', copy), row('2026-11-08 18:06:12', '', nb)))
      .toEqual(['2026-11-08T13:06:27-05:00', '2026-11-08T11:06:20-07:00', '2026-11-09T02:06:13+08:00', '2026-11-08T18:06:12Z']);
    // Away from any row of JiaYou's, only the partner's own wording says its clock; Neighbour Express's depot is on Toronto's.
    expect(times(row('2026-11-09 03:40:19', '', own), row('2026-11-09 05:41:00', '', copy), row('2026-11-09 04:16:21', 'Canada/BC/Burnaby', nb)))
      .toEqual(['2026-11-09T03:40:19Z', undefined, '2026-11-09T04:16:21-05:00']);
    // One notice on two clocks, and one that UTC would put after the lookup.
    expect(times(row('2026-11-12 00:31:29', '', own), row('2026-11-12 08:31:29', '', own))).toEqual([undefined, undefined]);
    expect(times(row('2026-12-01 07:00:00', '', own))).toEqual([undefined]);
  });

  it('gives Canada as the destination once a row or a partner names it', () => {
    const received = row('2026-09-07 10:00:00', '', 'Parcel data received');
    const destination = (...rows: ReturnType<typeof row>[]) => parseJiayouReply(reply([received, ...rows]), UNKNOWN, READ_AT).destination_country;
    expect(destination()).toBeUndefined();
    expect(destination(row('2026-09-08 09:30:00', 'Shenzhen', 'Your parcel arrives at the airport of the country of origin'))).toBeUndefined();
    for (const place of ['Canada', 'Vancouver', 'Regina SK', 'Canada/BC/Burnaby']) {
      expect(destination(row('2026-09-10 13:40:00', place, 'Your parcel has arrived at the destination airport')), place).toBe('CA');
    }
    expect(parseJiayouReply(DELIVERED, numberOf(DELIVERED), READ_AT).destination_country).toBe('CA');
  });

  it("dates the border's approval of the data on the clock of the city the parcel lands in", () => {
    const approval = "Your parcel's electronic customs clearance data has been approved by CBSA";
    const approved = (...rows: ReturnType<typeof row>[]) => parseJiayouReply(reply([row('2026-09-08 09:30:00', 'China', 'Your parcel arrives at the airport of the country of origin'),
      row('2026-09-09 07:20:00', 'Canada', approval), ...rows]), UNKNOWN, READ_AT).events!.find((event) => event.description === approval);
    const landing = row('2026-09-10 13:40:00', 'Canada', 'Your parcel has arrived at the destination airport');
    expect(approved(landing, row('2026-09-11 15:10:00', 'Vancouver', 'Your parcel has been released by customs'), row('2026-09-14 08:00:00', 'Regina SK', 'Out for delivery')))
      .toMatchObject({ time: '2026-09-09T07:20:00-07:00', time_zone: 'America/Vancouver', time_zone_basis: 'neighbour' });
    expect(approved(landing, row('2026-09-11 15:10:00', 'Toronto', 'Your parcel has been released by customs')))
      .toMatchObject({ time: '2026-09-09T07:20:00-04:00', time_zone: 'America/Toronto', time_zone_basis: 'neighbour' });
    // Not landed in a named city yet: its wall clock alone.
    expect(approved(landing)).toMatchObject({ local_time: '2026-09-09T07:20:00' });
    expect(approved(landing)).not.toHaveProperty('time');
  });

  it("gives the border's approval of the data no place: the parcel is still abroad", () => {
    const approval = row('2026-09-09 07:20:00', 'Canada', "Your parcel's electronic customs clearance data has been approved by CBSA");
    const read = parseJiayouReply(reply([row('2026-09-08 09:30:00', 'China', 'Your parcel arrives at the airport of the country of origin'), approval]), UNKNOWN, READ_AT);
    expect(read.events![0]).toMatchObject({ local_time: '2026-09-09T07:20:00', stage: 'in_transit' });
    expect(read.events![0]).not.toHaveProperty('location');
    expect(read.destination_country).toBe('CA');
  });

  it('reads a parcel UniUni returned, and one Neighbour Express delivered', () => {
    const returned = parseJiayouReply(RETURNED, numberOf(RETURNED), READ_AT);
    expect(returned).toMatchObject({ current_stage: 'returned', last_update: null, last_update_local: '2026-01-15T21:32:00', delivery_carrier: 'uniuni' });
    expect(returned.events!.find((event) => event.location === 'Sept-Îles QC Canada')).toMatchObject({
      time: '2025-11-08T21:20:00-05:00', time_zone: 'America/Toronto', stage: 'ready_for_pickup' });
    expect(returned.events!.find((event) => event.location === 'Hong Kong')).toMatchObject({ time_zone: 'Asia/Hong_Kong' });
    expect(returned.events!.find((event) => event.description!.startsWith('New tracking number assigned'))!.stage).toBeUndefined();
    expect(jiayouStage('item has been returned and is enroute to the sender')?.stage).toBe('exception');
    const nb = parseJiayouReply(NB, numberOf(NB), READ_AT);
    expect(nb).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'neighbour-express' });
    expect(nb.events![0]).toMatchObject({ location: 'Moncton NB', time: '2026-03-06T14:00:00-04:00', time_zone: 'America/Moncton' });
    // The partner's notice alone names it; a later row of the other partner's wins.
    expect(parseJiayouReply(reply([row('2026-03-02 18:00:05', '', 'shipping information received. your parcel is on its way to NB for delivery to you')]),
      UNKNOWN, READ_AT).delivery_carrier).toBe('neighbour-express');
    expect(parseJiayouReply(reply([row('2026-03-02 18:00:05', '', 'shipping information received. your parcel is on its way to NB for delivery to you'),
      row('2026-03-05 18:10:00', 'Mississauga ON', 'Parcel received by UniUni')]), UNKNOWN, READ_AT).delivery_carrier).toBe('uniuni');
    // Rows naming the place by its town and the country's code keep their wall clock alone.
    expect(parseJiayouReply(reply([row('2026-09-06 20:16:56', 'Toronto ON CA', 'Delivered')]), UNKNOWN, READ_AT).events![0])
      .toEqual({ local_time: '2026-09-06T20:16:56', location: 'Toronto ON CA', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' });
  });

  it('lists the notices that move nothing, a dated one by its pattern', () => {
    expect(statusMap.wholeWording).toBe(true);
    expect(statusMap.gaps.map(({ wording }) => wording)).toContain('delivery delayed to next business day');
    expect(statusMap.gapNote!(null, 'your parcel is expected to take off at 2026-08-27 07:00:00')).toMatch(/booked/);
    expect(statusMap.gapNote!(null, 'delivered')).toBeUndefined();
    expect(statusMap.stage(null, 'your parcel has arrived at the destination seaport')).toBe('in_transit');
    // Collected from the destination's seaport, not the first pickup in China.
    expect(jiayouStage('Your package has been picked up from the port.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The flight leaving the country of origin and the line-haul office after it, as JiaYou spells it.
    for (const wording of ['Left from departure country/region', 'Arrived at linehual office']) {
      expect(jiayouStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it("reads its own sentences under a provider's code", () => {
    const answer = (description: string) => statusMapAnswer({ carrier: 'jiayou', providerCode: 'InTransit_Other', description });
    expect(answer('Your package has completed export customs clearance')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Your parcel is expected to take off at 2026-08-27 07:00:00')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('A sentence JiaYou has not written')).toEqual({ kind: 'unknown' });
  });

  it("reads Neighbour Express's rows JiaYou copies after a second missed round", () => {
    const answer = (description: string) => statusMapAnswer({ carrier: 'jiayou', providerCode: null, description });
    expect(answer('the shipment cannot be delivered to the receiver after the second attempt and is returned to NB last-mile dispatch facility'))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(answer('Shipment Delayed - Held for Consignee')).toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it("reads Canada Post's rows JiaYou copies, from the customs release to the delivery to a shared mailbox", () => {
    const answer = (description: string) => statusMapAnswer({ carrier: 'jiayou', providerCode: null, description });
    expect(['Item was released by Customs and is now with Canada Post for processing', 'Item processed', 'Item arrived', 'Item departed',
      'Item in transit'].map(answer)).toEqual(Array(5).fill({ kind: 'mapped', stage: 'in_transit' }));
    expect(answer('Item out for delivery')).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(answer('Delivered to your community mailbox, parcel locker or apt./condo mailbox')).toEqual({ kind: 'mapped', stage: 'delivered' });
  });

  it("dates Canada Post's notice of the sender's data on Toronto's clock, not JiaYou's beside it", () => {
    const { events } = parseJiayouReply(reply([row('2026-01-15 09:18:20', 'China', 'The package has arrived at the warehouse and scanning is complete'),
      row('2026-01-15 09:18:29', '', 'Electronic information submitted by shipper')]), UNKNOWN, READ_AT);
    expect(events!.find((event) => event.description!.startsWith('Electronic')))
      .toMatchObject({ time: '2026-01-15T09:18:29-05:00', time_zone: 'America/Toronto', time_zone_basis: 'carrier' });
  });

  it('names Canada Post with the sixteen digits JiaYou assigns the parcel for it, never the reference it assigns for UniUni', () => {
    // Made up: a parcel JiaYou hands to Canada Post, under the number Canada Post tracks it by.
    const assigned = [row('2026-11-20 15:58:00', 'Dongguan', 'The package has arrived at the warehouse and scanning is complete'),
      row('2026-11-20 15:58:00', 'China', 'New tracking number assigned 9999999999999991')];
    const sent = parseJiayouReply(reply(assigned), UNKNOWN, READ_AT);
    expect(sent).toMatchObject({ destination_country: 'CA', delivery_carrier: 'canada-post', delivery_tracking_number: '9999999999999991' });
    expect(deliveryHandoff('jiayou', UNKNOWN, sent)).toEqual({ carrier: 'canada-post', number: '9999999999999991', basis: 'partner' });
    // Canada Post's own row names it too.
    const released = row('2026-11-27 17:18:00', 'MISSISSAUGA', 'Item was released by Customs and is now with Canada Post for processing');
    expect(parseJiayouReply(reply([...assigned, released]), UNKNOWN, READ_AT))
      .toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: '9999999999999991' });
    expect(parseJiayouReply(reply([released]), UNKNOWN, READ_AT)).toMatchObject({ delivery_carrier: 'canada-post' });
    expect(parseJiayouReply(reply([released]), UNKNOWN, READ_AT).delivery_tracking_number).toBeUndefined();
    // The number assigned to a parcel UniUni delivers is another of JiaYou's references, which UniUni tracks it by.
    const returned = parseJiayouReply(RETURNED, numberOf(RETURNED), READ_AT);
    expect(returned.delivery_carrier).toBe('uniuni');
    expect(returned.delivery_tracking_number).toBeUndefined();
  });

  it('reads an entry without rows as not found, a wrong or expired code as refused, and drops rows after the lookup', () => {
    expect(() => parseJiayouReply(NOT_FOUND, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJiayouReply(reply([]), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [REFUSED, EXPIRED]) {
      expect(jiayouCodeRefused(body)).toBe(true);
      expect(() => parseJiayouReply(body, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    expect(jiayouCodeRefused(NOT_FOUND)).toBe(false);
    expect(jiayouCodeRefused('<html></html>')).toBe(false);
    const later = parseJiayouReply(reply([row('2026-11-30 10:00:00', 'Dongguan', 'Parcel data received'),
      row('2026-12-02 10:00:00', 'Dongguan', 'The package has been sorted and sent from the warehouse')]), UNKNOWN, READ_AT);
    expect(later.events!.map((event) => event.local_time)).toEqual(['2026-11-30T10:00:00']);
    expect(() => parseJiayouReply(reply([row('2026-12-02 10:00:00', '', 'Parcel data received')]), UNKNOWN, READ_AT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads another number, an empty, malformed or challenged reply as not found', () => {
    expect(() => parseJiayouReply(JSON.stringify({ code: 1, msg: null, data: [], success: true }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJiayouReply(JSON.stringify({ code: 0, msg: '系统繁忙', data: null, success: false }), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJiayouReply(NOT_FOUND, PUBLIC[0]!)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJiayouReply('<html><script>var arg1=\'x\';acw_sc__v2</script></html>', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['', '<html><title>佳邮国际官网</title></html>', '[]', JSON.stringify({ success: true }), reply('rows'), reply(['x']),
      reply([row('2026-02-30 10:00:00', '', 'Parcel data received')]), reply([row('2026-02-10', '', 'Parcel data received')])]) {
      expect(() => parseJiayouReply(body, UNKNOWN), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a picture, sends its code under its key, and takes a new key after a refused, expired or unread code', async () => {
    const { fetcher, keys, searches } = site();
    const answers = ['abc', 'zzzz', 'old0', 'fzra'];
    const solveCaptcha = vi.fn(async (image: Uint8Array) => { expect(Buffer.from(image).equals(PICTURE)).toBe(true); return answers.shift()!; });
    await expect(new JiayouTracker({ fetcher, solveCaptcha }).fetch(` ${UNKNOWN} `, { budgetMs: 60_000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(searches()).toBe(3);
    const found = await new JiayouTracker({ fetcher: site({ body: reply(JSON.parse(DELIVERED).data[0].fromDetail) }).fetcher,
      solveCaptcha: async () => 'fzra' }).fetch(UNKNOWN);
    expect(found).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'uniuni' });
  });

  it('gives up as a challenge after its pictures, reads a blocked picture as a challenge, and sends nothing for a bad number', async () => {
    const refused = site({ accepted: 'none' });
    await expect(new JiayouTracker({ fetcher: refused.fetcher, solveCaptcha: async () => 'zzzz' }).fetch(UNKNOWN, { budgetMs: 60_000 }))
      .rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('4 refused, 0 unread') });
    expect(refused.searches()).toBe(4);
    const blocked = site({ picture: () => new Response('<html><script>acw_sc__v2</script></html>', { headers: { 'Content-Type': 'text/html' } }) });
    await expect(new JiayouTracker({ fetcher: blocked.fetcher, solveCaptcha: async () => 'fzra' }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'challenge' });
    const forbidden = site({ picture: () => new Response('', { status: 403 }) });
    await expect(new JiayouTracker({ fetcher: forbidden.fetcher, solveCaptcha: async () => 'fzra' }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'challenge' });
    const limited = site({ picture: () => new Response('', { status: 429 }) });
    await expect(new JiayouTracker({ fetcher: limited.fetcher, solveCaptcha: async () => 'fzra' }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'rate_limited' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['JY1', 'JY/0000000001', 'ABCDEFGHIJ']) await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });

  it('recognizes a number the tracker holds, and not one it answers without rows, reading the picture itself', async () => {
    await expect(adapter(environment(site().fetcher)).recognize!(UNKNOWN, {})).resolves.toEqual({ known: false });
    const held = await adapter(environment(site({ body: reply(JSON.parse(DELIVERED).data[0].fromDetail) }).fetcher)).recognize!(UNKNOWN, {});
    expect(held).toMatchObject({ known: true, lastActivityAt: '2026-09-01T18:55:06.000Z' });
    await expect(adapter(environment(vi.fn<typeof fetch>())).recognize!('JY/0000000001', {})).resolves.toEqual({ known: false });
  }, 30_000);
});
