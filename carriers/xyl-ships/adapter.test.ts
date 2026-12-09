import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { normalizeXylShipsNumber, parseXylShips } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { xylShipsStage } from './status.js';

const NUMBER = 'NUDE9999999980EX';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/tracking.json', import.meta.url), 'utf8'));
const instance = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('XYL-Ships tracker', () => {
  it('binds the whole number, keeps the stated offsets and maps the wordings', () => {
    const result = parseXylShips(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: '2026-01-10T22:05:00+08:00', expected_delivery: null });
    expect(result.events).toHaveLength(8);
    expect(result.events!.map(event => event.stage)).toEqual(Array(8).fill('in_transit'));
    expect(result.events![0]).toMatchObject({ time: '2026-01-10T22:05:00+08:00', location: 'Los Angeles, CA', stage_source: 'carrier_map' });
    expect(result.events![1]).not.toHaveProperty('location');
    expect(result.events!.every(event => event.time?.endsWith('+08:00') && !event.local_time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE/);
  });

  it('holds the round and the delivery back as steps its plan wrote ahead, whatever their clocks', async () => {
    expect(parseXylShips(fixture(), NUMBER)).toMatchObject({
      written_ahead: ['2026-01-12T03:15:00+08:00', '2026-01-11T21:40:00+08:00'],
      planned_events: [
        { time: '2026-01-11T21:40:00+08:00', description: 'Parcel currently being delivered', location: 'Los Angeles, CA', stage: 'out_for_delivery' },
        { time: '2026-01-12T03:15:00+08:00', description: 'Delivered', location: 'Los Angeles, CA', stage: 'delivered' },
      ] });
    const tracked = await instance(vi.fn(async () => Response.json(fixture()))).track({ number: NUMBER });
    expect(tracked).toMatchObject({ current_stage: 'in_transit', planned_events: [{ stage: 'out_for_delivery' }, { stage: 'delivered' }] });
    expect(tracked.events!.some(event => event.stage === 'delivered' || event.stage === 'out_for_delivery')).toBe(false);
    // An answer with only those steps has no history yet.
    const plan = fixture(); plan.data.events = plan.data.events.slice(0, 2);
    expect(() => parseXylShips(plan, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: ['2026-01-12T03:15:00+08:00', '2026-01-11T21:40:00+08:00'],
      plannedEvents: [expect.objectContaining({ stage: 'out_for_delivery' }), expect.objectContaining({ stage: 'delivered' })] }));
  });

  it('gives the recipient\'s street and town and the country the parcel is addressed to', () => {
    expect(parseXylShips(fixture(), NUMBER)).toMatchObject({ receiver_address: '1 Sample Street\nSample City', destination_country: 'US' });
    const bare = fixture();
    bare.data.receiving_address = null;
    delete bare.data.receiving_city;
    bare.data.destination_country = 'United States';
    const result = parseXylShips(bare, NUMBER);
    expect(result).not.toHaveProperty('receiver_address');
    expect(result).not.toHaveProperty('destination_country');
    const town = fixture();
    town.data.receiving_address = '';
    expect(parseXylShips(town, NUMBER).receiver_address).toBe('Sample City');
    const odd = fixture();
    odd.data.receiving_city = 7;
    expect(() => parseXylShips(odd, NUMBER)).toThrow('invalid tracking field');
  });

  it('reads the flight, the clearance and the duties customs waits on', () => {
    expect(xylShipsStage(null, 'Package in transit. Flight containing package has departed.')).toBe('in_transit');
    expect(xylShipsStage(null, 'Initiated customs clearance at destination country.')).toBe('customs');
    for (const wording of ['Customs clearance delayed: 81.97 EUR in duties pending payment', 'Customs clearance delayed: 12,50 GBP in duties pending payment.']) {
      expect(xylShipsStage(null, wording), wording).toBe('customs');
    }
    expect(xylShipsStage(null, 'Customs clearance delayed: inspection pending')).toBeUndefined();
    // Customs inspecting the parcel holds it until release; the sorting warehouse after it moves it on.
    expect(xylShipsStage(null, 'The package is currently under inspection at locally ,awaiting release')).toBe('customs');
    expect(xylShipsStage(null, 'Arriving at the local sorting warehouse')).toBe('in_transit');
  });

  it('reads the leg through Hong Kong, the hub in whatever country the parcel flew to and customs holding it there', () => {
    for (const wording of ['Departed Shenzhen, transporting to Hong Kong sorting hub', 'Arrived at Hong Kong sorting center',
      'Departed Hong Kong by air', 'Arrived at hub in Exampleland', 'Arrived at hub in Sample Republic']) {
      expect(xylShipsStage(null, wording), wording).toBe('in_transit');
    }
    expect(xylShipsStage(null, 'Arrived at hub')).toBeUndefined();
    expect(xylShipsStage(null, 'Package detained by Customs')).toBe('customs');
  });

  it('reads the explicit absence, and keeps other refusals and malformed replies apart', () => {
    expect(() => parseXylShips({ code: -1, message: { error: '未找到对应的物流订单' } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [{ code: -1, message: { error: '系统繁忙' } }, { code: 1, data: null }]) {
      expect(() => parseXylShips(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const payload of [null, {}, { code: '0', data: {} }, { code: 0, data: [] }]) {
      expect(() => parseXylShips(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const empty = fixture(); empty.data.events = [];
    expect(() => parseXylShips(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('rejects another shipment and malformed scans', () => {
    for (const mutate of [
      (p: ReturnType<typeof fixture>) => { p.data.transfer_no = 'NUDE9999999981EX'; },
      (p: ReturnType<typeof fixture>) => { p.data.transfer_no = NUMBER + '1'; },
      (p: ReturnType<typeof fixture>) => { delete p.data.transfer_no; },
      (p: ReturnType<typeof fixture>) => { p.data.events = {}; },
      (p: ReturnType<typeof fixture>) => { p.data.events[0].event_time = '2026-01-12 03:15:00'; },
      (p: ReturnType<typeof fixture>) => { p.data.events[0].event_time = '2026-02-30T03:15:00+08:00'; },
      (p: ReturnType<typeof fixture>) => { p.data.events[0].content = null; },
      (p: ReturnType<typeof fixture>) => { p.data.events[0].content = '<html>Denied</html>'; },
      (p: ReturnType<typeof fixture>) => { p.data.events[0].location = 7; },
    ]) {
      const p = fixture(); mutate(p);
      expect(() => parseXylShips(p, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('orders scans by instant, removes exact duplicates and leaves a new wording unmapped', () => {
    const p = fixture(); p.data.events.reverse(); p.data.events.push(p.data.events[0]);
    const sorted = parseXylShips(p, NUMBER);
    expect(sorted.events).toHaveLength(8);
    expect(sorted.written_ahead).toHaveLength(2);
    expect(sorted.events![0]!.time).toBe('2026-01-10T22:05:00+08:00');
    p.data.events.push({ id: 9011, content: 'Parcel returned to the warehouse', event_time: '2026-01-13T09:00:00+08:00', location: '', order: 999001 });
    const result = parseXylShips(p, NUMBER);
    expect(result.status).toBe('unknown'); expect(result).not.toHaveProperty('current_stage');
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads the quotes and ampersands the tracker escapes for HTML', () => {
    const p = fixture();
    p.data.events[0] = { ...p.data.events[0], location: 'Example&#039;s Hub &amp; Depot', content: 'Delivered to &quot;front door&quot;' };
    const event = parseXylShips(p, NUMBER).events![0]!;
    expect(event).toMatchObject({ location: "Example's Hub & Depot", description: 'Delivered to "front door"' });
  });

  it('uses the supplied transport and the tracker GET without a session', async () => {
    const fetcher = vi.fn(async (url, init) => {
      expect(String(url)).toBe(`https://siking-track.com/api/tracking/?transfer_no=${NUMBER}&documentCode=${NUMBER}`);
      expect(init?.redirect).toBe('manual'); expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).get('cookie')).toBeNull();
      return Response.json(fixture());
    });
    const result = await instance(fetcher).track({ number: NUMBER.toLowerCase() }, { budgetMs: 1000 });
    expect(result.events).toHaveLength(8); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([403, 429, 302, 503])('never retries an HTTP %s or turns it into absence', async status => {
    const fetcher = vi.fn(async () => new Response('refused', { status }));
    await expect(instance(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: status === 403 ? 'challenge' : status === 429 ? 'rate_limited' : status === 503 ? 'maintenance' : 'transport' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('maps every recorded wording, a customs hold at the border among them', () => {
    for (const entry of statuses.entries) expect(xylShipsStage(null, entry.wording), entry.wording).toBe(entry.stage);
    expect(xylShipsStage(null, 'Detained by customs officials')).toBe('customs');
  });

  it('keeps HTML challenges and malformed JSON distinct from absence', async () => {
    for (const [body, kind] of [['<title>Just a moment</title>', 'challenge'], ['<html>maintenance</html>', 'schema']]) {
      const fetcher = vi.fn(async () => new Response(body));
      await expect(instance(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('retries only a network failure and honors cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(Response.json(fixture()));
    expect((await instance(fetcher).track({ number: NUMBER })).events).toHaveLength(8);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const controller = new AbortController(); controller.abort(); fetcher.mockClear();
    await expect(instance(fetcher).track({ number: NUMBER }, { signal: controller.signal })).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('asks an XLWL waybill typed without its suffix with EXP, then EX, and gives the whole waybill it found', async () => {
    const bare = 'XLWL9999999980';
    const found = (whole: string) => { const reply = fixture(); reply.data.transfer_no = whole; return Response.json(reply); };
    const missing = () => Response.json({ code: -1, message: { error: '未找到对应的物流订单' } });
    const asked = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('transfer_no'));
    let fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(found(`${bare}EXP`));
    expect(await instance(fetcher).track({ number: bare.toLowerCase() })).toMatchObject({ canonical_tracking_number: `${bare}EXP` });
    expect(asked(fetcher)).toEqual([`${bare}EXP`]);
    fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockResolvedValueOnce(found(`${bare}EX`));
    expect(await instance(fetcher).track({ number: bare })).toMatchObject({ canonical_tracking_number: `${bare}EX` });
    expect(asked(fetcher)).toEqual([`${bare}EXP`, `${bare}EX`]);
    fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing());
    await expect(instance(fetcher).track({ number: bare })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // A refusal is no absence: the second suffix is not asked.
    fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('refused', { status: 403 }));
    await expect(instance(fetcher).track({ number: bare })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // A whole waybill asks as typed and names no other number.
    fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(found(`${bare}EX`));
    expect((await instance(fetcher).track({ number: `${bare}EX` })).canonical_tracking_number).toBeUndefined();
    expect(detectCarrierMatch(bare)).toMatchObject({ carrier: 'xyl-ships', confidence: 'high' });
  });

  it('asks a NUDE waybill typed without its EX with EX, and gives the whole waybill it found', async () => {
    const bare = 'NUDE9999999981';
    const found = () => { const reply = fixture(); reply.data.transfer_no = `${bare}EX`; return Response.json(reply); };
    const asked = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('transfer_no'));
    let fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(found());
    expect(await instance(fetcher).track({ number: bare.toLowerCase() })).toMatchObject({ canonical_tracking_number: `${bare}EX` });
    expect(asked(fetcher)).toEqual([`${bare}EX`]);
    fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: -1, message: { error: '未找到对应的物流订单' } }));
    await expect(instance(fetcher).track({ number: bare })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(detectCarrierMatch(bare)).toMatchObject({ carrier: 'xyl-ships', confidence: 'high' });
  });

  it('refuses fragments and lists without a request, and claims NUDE, XLWL and FXLP numbers whole', async () => {
    expect(normalizeXylShipsNumber(' nude 9999 9999 80ex ')).toBe(NUMBER);
    for (const value of ['NUDE', NUMBER + ',NUDE9999999981EX', 'NUDE-9999999980EX/']) {
      const fetcher = vi.fn<typeof fetch>();
      await expect(instance(fetcher).track({ number: value })).rejects.toMatchObject({ kind: 'invalid_input' });
      expect(fetcher).not.toHaveBeenCalled();
    }
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'xyl-ships' });
    for (const number of ['XLWL8261937504EX', 'XLWL8261937517EXP']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'xyl-ships', confidence: 'high' });
    }
    expect(detectCarrierMatch('FXLP9999999980DH')).toMatchObject({ carrier: 'xyl-ships', confidence: 'high' });
    for (const number of ['XLWL826193750EX', 'XLWL82619375040EX', 'XLWL8261937504EXPP', 'XLWL8261937504XP', 'XLWX8261937504EX',
      'FXLP999999998DH', 'FXLP99999999800DH', 'FXLP9999999980EX', 'FXLP9999999980DHX', 'XLP9999999980DH',
      'NUDE999999998', 'NUDE99999999800', 'NUDE9999999980EXP', 'NUDE9999999980E']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('xyl-ships');
    }
    expect(instance(vi.fn<typeof fetch>()).recognize).toBeUndefined();
  });
});
