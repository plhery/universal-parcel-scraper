import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter, CHUANSHANJIA_API, ChuanshanjiaTracker } from './adapter.js';
import { normalizeChuanshanjiaNumber, parseChuanshanjia } from './parser.js';
import { chuanshanjiaStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Made-up numbers: no Chuanshanjia number is public.
const NUMBER = 'CSJ0000000001';
const UNKNOWN = 'CSJ0000000009';

type Row = Record<string, unknown>;
type Item = Row & { details: Row[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Item[];
const changed = (name: string, change: (item: Item) => void) => {
  const reply = fixture(name);
  change(reply[0]!);
  return reply;
};
// The tracker answers with JSON labelled as an HTML page.
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chuanshanjia tracking lookup', () => {
  it('asks the tracking page\'s lookup for the whole number in capitals, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ChuanshanjiaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' csj 0000-0000 01 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe('https://api.szcsjwl.cn/index/tracknumber/getTrackingByNos?nos=CSJ0000000001');
    expect(String(url)).toBe(`${CHUANSHANJIA_API}?nos=${NUMBER}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'application/json',
      'Accept-Language': 'zh-CN', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'chuanshanjia', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the system\'s layout newest first on Beijing time, abroad too, staged by the system\'s wording', () => {
    const result = parseChuanshanjia(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-05-14T13:42:10+08:00', expected_delivery: null,
      destination_country: 'US' });
    expect(result.events!.every((event) => event.time && !event.local_time)).toBe(true);
    expect(result).not.toHaveProperty('last_update_local');
    // The repeated row is read once; a town and state opening a row abroad become its location, with the ZIP code.
    expect(result.events!.map((event) => [event.time, event.location, event.description, event.stage])).toEqual([
      ['2026-05-14T13:42:10+08:00', 'Sample Town, 00000', 'Delivered', 'delivered'],
      ['2026-05-13T05:12:47+08:00', 'Sample City, Sample State, 00000', 'Accepted at logistics carrier Regional Destination Facility', 'in_transit'],
      ['2026-05-12T18:20:00+08:00', undefined, 'Leave the Sample Port processing center', 'in_transit'],
      ['2026-05-12T11:05:00+08:00', 'Sample Port', 'Import customs clearance', 'customs'],
      ['2026-05-11T06:45:00+08:00', undefined, 'Arrive at the destination international airport', 'in_transit'],
      ['2026-05-10T23:30:00+08:00', undefined, 'Departure from the airport of origin domestic', 'in_transit'],
      ['2026-05-10T15:10:00+08:00', undefined, 'Arrival at domestic internationality airport', 'in_transit'],
      ['2026-05-09T20:15:42+08:00', undefined, 'Goods leave the operation center', 'in_transit'],
      ['2026-05-09T10:02:18+08:00', undefined, 'Arrive at the cross border receiving point', 'accepted'],
      ['2026-05-08T16:30:00+08:00', undefined, 'Order information received', 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/中国|天/);
  });

  it('reads the array encoded once more as a JSON string, as other trackers of the system send it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(JSON.stringify(fixture('delivered')))));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'registered' });
    const broken = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify('[{"no":')));
    await expect(carrier(broken).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('takes the summary\'s status, in Chinese or in English, only when no scan has a stage', () => {
    const unstaged = (status: string, toCountry: string) => changed('delivered', (item) => {
      item.status = status;
      item.toCountry = toCountry;
      item.details = [{ create_time: '2026-05-09 08:00:00', content: '已入仓' }];
    });
    expect(parseChuanshanjia(unstaged('运输途中', '美国'), NUMBER)).toMatchObject({ current_stage: 'in_transit',
      current_stage_source: 'carrier_map', last_status_text: '已入仓', destination_country: 'US' });
    expect(parseChuanshanjia(unstaged('In Transit', 'United States'), NUMBER)).toMatchObject({ current_stage: 'in_transit', destination_country: 'US' });
    const unread = parseChuanshanjia(unstaged('Synthetic status', 'Sample Land'), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', destination_country_name: 'Sample Land' });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads only the tracker\'s unknown-number answer as not found, and binds the reply to the number asked', () => {
    // The live answer to a number Chuanshanjia does not hold, and the same in English.
    expect(() => parseChuanshanjia(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found', provider: 'Chuanshanjia' }));
    expect(() => parseChuanshanjia(changed('not-found', (item) => { item.status = 'Not Found'; }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseChuanshanjia(changed('not-found', (item) => { item.details = fixture('delivered')[0]!.details; }), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChuanshanjia(changed('delivered', (item) => { item.details = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseChuanshanjia(fixture('not-found'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Chuanshanjia answered for another shipment' }));
    expect(() => parseChuanshanjia({ success: false }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChuanshanjia(changed('delivered', (item) => { item.details[0]!.create_time = '2026-05-14 24:00:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'Chuanshanjia returned an invalid scan time' }));
    expect(() => parseChuanshanjia(changed('delivered', (item) => { item.details[0]!.create_time = '2026-02-30 10:00:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unknown number, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://api.szcsjwl.cn/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><script>var arg1=\'00\';document.cookie="acw_sc__v2=00"</script></html>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>系统发生错误</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it('recognizes a number the tracker has scans for and not one it answers unknown, without a request for anything else', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    await expect(carrier(known).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('not-found')));
    await expect(carrier(unknown).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const other = vi.fn<typeof fetch>();
    await expect(carrier(other).recognize!('CS00001')).resolves.toEqual({ known: false });
    expect(other).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    });

  it('takes letters and digits with one digit at least, without a request for anything else', async () => {
    expect(normalizeChuanshanjiaNumber('csj 0000 0000 01')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['CS00001', 'SAMPLETRACKING', `CS${'0'.repeat(40)}`, 'CSJ/0000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(carrier(fetcher)).toMatchObject({ id: 'chuanshanjia', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('sends a read that hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([60, 120]);
  });
});

describe('Chuanshanjia status vocabulary', () => {
  it('records the wording seen live as the not-found gap, and stages by the system\'s wording', () => {
    for (const entry of statuses.entries as { wording: string; unmapped?: boolean }[]) {
      expect(entry.unmapped, entry.wording).toBe(true);
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBeUndefined();
      expect(statusMap.gaps.map((gap) => gap.wording), entry.wording).toContain(normalizeStatusWording(entry.wording));
    }
    expect(chuanshanjiaStage('Order information received')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(chuanshanjiaStage('Out for delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(chuanshanjiaStage('已入仓')).toBeNull();
    expect(statusMap.stage(null, 'synthetic note')).toBeUndefined();
  });
});
