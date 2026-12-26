import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, TIPTOP_API, TIPTOP_CALLBACK, tipTopLookupUrl, TipTopTracker } from './adapter.js';
import { normalizeTipTopNumber, parseTipTop } from './parser.js';
import { statusMap, templateRow, tipTopStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Two public samples delivered in the United States, a made-up parcel to Poland and a made-up unknown number.
const USPS = 'YHC251680104328CN';
const CHINESE = 'YHC251680103912CN';
const PLANNED = 'YHC990000000017CN';
const UNKNOWN = 'YH990000000017CN';

type Row = Record<string, unknown>;
type Item = Row & { details: Row[] };
type Reply = Row & { data: Item[] };

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(text(name).replace(/^[A-Za-z]+\((.*)\)\s*$/s, '$1')) as Reply;
const changed = (change: (item: Item, reply: Reply) => void, name = 'planned') => {
  const reply = fixture(name);
  change(reply.data[0]!, reply);
  return reply;
};
const reply = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const jsonp = (body: unknown) => reply(`${TIPTOP_CALLBACK}(${JSON.stringify(body)})`);
const answering = (name: string) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(TIPTOP_API)
  ? jsonp(fixture(name)) : new Response('', { status: 503 })));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const scan = (date: string, description: string, location = '', offset = '+08:00') => ({ trk_id: '1', tbs_id: '1', childpiece_id: null,
  track_occur_date: date, track_location: location, track_description: description, track_description_en: description,
  track_code: '', track_status: '', track_status_cnname: '', track_status_enname: '', gmt_offset: offset });

describe('TipTop HTTP adapter', () => {
  it('asks the platform’s lookup for the whole number in capitals, through the supplied transport', async () => {
    const fetcher = answering('delivered');
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TipTopTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' yhc 2516 8010 4328 cn ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(TIPTOP_API);
    expect(asked.searchParams.get('param')).toBe(`{"sp":"","nums":["${USPS}"]}`);
    expect(String(url)).toBe(tipTopLookupUrl(USPS));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'tiptop', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads every scan of a parcel to the United States at its stated offset, and none of the shop’s or the forwarder’s numbers', () => {
    const result = parseTipTop(fixture('delivered'), USPS);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, In/At Mailbox',
      last_update: '2025-05-28T14:16:00-05:00', expected_delivery: null, destination_country: 'US' });
    expect(result).not.toHaveProperty('written_ahead');
    expect(result.events).toHaveLength(31);
    expect(result.events!.slice(11, 14).map((event) => [event.time, event.location, event.description, event.stage])).toEqual([
      ['2025-05-26T01:31:00-04:00', 'SPRINGFIELD GARDENS, NY', 'Accepted at USPS Origin Facility', 'accepted'],
      ['2025-05-24T19:30:00-04:00', 'JFK, JFK', 'Handover to local carrier', 'in_transit'],
      ['2025-05-24T08:00:00-04:00', 'JFK, JFK', 'Clearance agency picked', 'in_transit'],
    ]);
    const json = JSON.stringify(result);
    for (const item of fixture('delivered').data) for (const key of ['shipper_hawbcode', 'channel_hawbcode', 'track_status_name']) expect(json).not.toContain(item[key]);
  });

  it('keeps the town’s wall clock on Chinese rows in the United States, with the town they name as the place', () => {
    const events = parseTipTop(fixture('delivered-chinese'), CHINESE).events!;
    const shown = (index: number) => { const event = events.at(index)!; return [event.time ?? event.local_time, event.location, event.description, event.stage]; };
    expect(shown(0)).toEqual(['2025-05-07T11:04:00', 'MISSION, TX, 78573', '已妥投【MISSION， TX 78573】', 'delivered']);
    expect(shown(1)).toEqual(['2025-05-07T06:10:00', 'MISSION, TX, 78573', '出门投递【MISSION， TX 78573】', 'out_for_delivery']);
    // A town cut short is no place.
    expect(shown(4)).toEqual(['2025-05-07T00:32:00', undefined, '快件离开处理中心【MCALLEN TX DISTRIBUT】', 'in_transit']);
    // Neither a place nor a code tells whose clock this one is on.
    expect(shown(7)).toEqual(['2025-05-05T01:06:00', undefined, '邮件国际运输经转中', 'in_transit']);
    expect(shown(-9)).toEqual(['2025-04-29T20:11:00+08:00', 'SH', '出口清关完成【SH】', 'in_transit']);
    expect(shown(-1)).toEqual(['2025-04-22T12:51:43+08:00', undefined, 'Shipment information received', 'registered']);
  });

  it('dates the scans in the United States by their towns when the tracker is asked through a tracker', async () => {
    const answer = await createTracker({ fetcher: answering('delivered-chinese'), providers: [], env: {} }).track({ number: CHINESE, carrier: 'tiptop' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'tiptop', source: 'tiptop', result: { current_stage: 'delivered' } });
    expect(answer.result.events[0]).toMatchObject({ time: '2025-05-07T11:04:00-05:00', local_time: '2025-05-07T11:04:00',
      time_zone: 'America/Chicago', time_zone_basis: 'place' });
  });

  it('holds the plan of a parcel to Europe back whatever its clocks, and leaves the parcel at the warehouse’s arrival', () => {
    const result = parseTipTop(fixture('planned'), PLANNED);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      last_status_text: 'The package has arrived at the warehouse and scanning is complete', last_update: '2026-03-03T10:41:20+08:00', destination_country: 'PL' });
    expect(result.events!.map((event) => [event.time, event.location, event.description, event.stage])).toEqual([
      ['2026-03-03T10:41:20+08:00', 'YIWU', 'The package has arrived at the warehouse and scanning is complete', 'accepted'],
      ['2026-03-02T15:20:10+08:00', undefined, 'Shipment information received', 'registered'],
    ]);
    expect(result.written_ahead).toHaveLength(14);
    const planned = result.planned_events as { description: string }[];
    expect(planned).toHaveLength(14);
    expect(planned.at(0)).toMatchObject({ time: '2026-03-04T15:12:30+08:00', description: 'Shipment departed from facility' });
    expect(planned.at(-1)).toMatchObject({ time: '2026-04-09T11:35:00+08:00', description: 'Delivery', stage: 'delivered' });
  });

  it('keeps a departure from the warehouse at another interval than the plan’s as a scan', () => {
    for (const [clock, kept] of [['2026-03-03 10:43:48', true], ['2026-03-04 14:41:19', true], ['2026-03-04 14:41:20', false], ['2026-03-04 15:41:20', true]] as const) {
      const moved = parseTipTop(changed((item) => { item.details.find((row) => row.track_code === 'DF')!.track_occur_date = clock; }), PLANNED);
      expect(moved.current_stage, clock).toBe(kept ? 'in_transit' : 'accepted');
      expect(moved.planned_events, clock).toHaveLength(kept ? 13 : 14);
    }
  });

  it('reads a parcel with nothing but planned rows as no history, with the plan', () => {
    const only = changed((item) => { item.details = item.details.slice(0, 13); });
    expect(() => parseTipTop(only, PLANNED)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead',
      plannedEvents: expect.arrayContaining([expect.objectContaining({ description: 'Item out for delivery' })]) }));
  });

  it('names who took a delivered parcel, and nobody for one on its way', () => {
    const signed = (words: string) => parseTipTop(changed((item) => {
      item.signatory_name = 'SAMPLE RECIPIENT';
      item.details = [scan('2026-07-08 08:00:00', words, 'SAMPLE TOWN, NY', '-04:00')];
    }), PLANNED);
    expect(signed('Delivered, Left with Individual')).toMatchObject({ current_stage: 'delivered', signed_by: 'SAMPLE RECIPIENT' });
    expect(signed('Out for Delivery')).not.toHaveProperty('signed_by');
  });

  it('leaves a parcel with no staged scan unknown', () => {
    const unstaged = parseTipTop(changed((item) => { item.details = [scan('2026-07-07 07:00:00', 'Sample Status Note', 'YIWU')]; }), PLANNED);
    expect(unstaged).toMatchObject({ status: 'unknown', last_update: '2026-07-07T07:00:00+08:00' });
    expect(unstaged).not.toHaveProperty('current_stage');
  });

  it('reads only the tracker’s unknown-number answer as not found, a parcel without scans as no history, and rejects a changed reply', () => {
    expect(() => parseTipTop(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTipTop({ success: 0, cnmessage: '参数错误', enmessage: 'Parameter error' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTipTop(changed((item) => { item.details = []; }), PLANNED)).toThrow(NoHistoryError);
    for (const change of [
      (item: Item) => { item.server_hawbcode = UNKNOWN; },
      (item: Item, whole: Reply) => { whole.data.push({ ...item }); },
    ]) expect(() => parseTipTop(changed(change), PLANNED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const change of [
      (item: Item) => { (item as Row).details = null; },
      (item: Item) => { (item.details as unknown[])[0] = 'Delivery'; },
      (item: Item) => { item.details[0]!.track_occur_date = '2026-02-30 08:00:00'; },
      (item: Item) => { item.details[0]!.track_location = 12; },
      (item: Item) => { item.destination_country = 12; },
    ]) expect(() => parseTipTop(changed(change), PLANNED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unknown number, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.tiptop56.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><script>document.cookie="acw_sc__v2=00"</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('otherCallback({})')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const)('preserves HTTP %s as %s, without a retry', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
    await expect(carrier(fetcher).track({ number: USPS })).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('refuses numbers outside TipTop’s layouts, and pre-aborted or spent lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['YHC25168010432CN', 'YHC2516801043280CN', 'YHC251680104328US', 'YHD251680104328CN', `YHC${'2'.repeat(70)}CN`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    await expect(carrier(fetcher).track({ number: USPS }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(fetcher).track({ number: USPS }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTipTopNumber('yh-9900-0000-0017-cn')).toBe(UNKNOWN);
  });

  it('sends a read that fails to connect or hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(jsonp(fixture('delivered')));
    await expect(carrier(flaky).track({ number: USPS })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const started = performance.now();
    const slow = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(slow.fetcher).track({ number: USPS }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(slow.ended.map((at) => at - started)).toEqual([60, 120]);
  });
});

describe('TipTop numbers', () => {
  it('files YHC under TipTop, and asks its tracker about YH', async () => {
    expect(detectCarrierMatch(USPS)).toMatchObject({ carrier: 'tiptop', confidence: 'high' });
    expect(detectCarrierMatch(UNKNOWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['tiptop'] });
    for (const countryHint of [undefined, 'NL', 'CH']) expect(recognitionAskedCarriers(UNKNOWN, { countryHint })).toEqual(['tiptop']);
    await expect(carrier(answering('delivered')).recognize!(USPS)).resolves.toMatchObject({ known: true });
  });
});

describe('TipTop status vocabulary', () => {
  it('maps every wording it recorded to the stage recorded for it, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, entry.wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'tiptop', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
      expect(tipTopStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(tipTopStage('出门投递【SAMPLE TOWN， NY 09999】')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(tipTopStage('Sample Status Note')).toBeNull();
  });

  it('knows the plan’s rows by their wording, and none of the scans’', () => {
    for (const entry of statuses.entries) expect(templateRow(entry.wording), entry.wording).toBe(/plan|cut short/.test(entry.note ?? ''));
    for (const name of ['delivered', 'delivered-chinese']) for (const row of fixture(name).data[0]!.details) {
      expect(templateRow(String(row.track_description_en)), String(row.track_description_en)).toBe(false);
    }
  });
});
