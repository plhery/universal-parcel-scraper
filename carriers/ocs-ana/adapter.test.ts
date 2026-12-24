import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ocsHistoryUrl, ocsLookupUrl, OcsTracker } from './adapter.js';
import { OCS_CHINA_LOOKUP, parseOcsChina } from './china.js';
import { normalizeOcsNumber, OCS_LOOKUP, ocsRoute, ocsWording, parseOcs } from './parser.js';
import { ocsChinaStage, ocsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '100000000004';
const EXPORT = '20000000005';
const UNKNOWN = '100000000015';
// The public sample OCS China's reply in the fixtures is about; it is in numbers.json.
const CHINA = '366256104712';
// The public sample OCS China's not-found reply in the fixtures is about.
const CHINA_MISSING = '19302862854';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const changed = (name: string, change: (html: string) => string) => change(fixture(name));
const reply = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
// OCS China's answer for a waybill it does not hold, about the waybill asked.
const chinaMissing = (number: string) => reply('china-not-found').replaceAll(CHINA_MISSING, number);
// What the lookup answers: a refresh to OCS's history page, or to a delivery company's tracker.
const toHistory = (number: string) => `<HEAD><META HTTP-EQUIV=refresh CONTENT="0;URL=https://webcsw.ocs.co.jp/csw/ECSWG0201R00003P.do?cwbno=${number}"></HEAD>`;
const toSagawa = (number: string) => `<HEAD><META HTTP-EQUIV=refresh CONTENT="0;URL=\thttps://k2k.sagawa-exp.co.jp/cgi-bin/mall.mmcgi?oku01=${number}"></HEAD>`;
const toYamatoIntro = (number: string, partner = number) => '<HEAD><META HTTP-EQUIV=refresh CONTENT="0;URL=intro20171204.php?'
  + `Cwbno=${number}&DCode=127&DName=%83%84%83%7D%83g&VNo=${partner}&Rdo1=ON&COUrl=http%3A%2F%2Ftoi.kuronekoyamato.co.jp%2Fcgi-bin%2Ftneko&LiPTN="></HEAD>`;
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const json = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
/** The waybill a request to OCS China asks for. */
const askedOf = (init?: RequestInit) => new URLSearchParams(String(init?.body ?? '')).get('numbers[]') ?? '';
/**
 * A site whose lookup, history page and OCS China answer with these, anew for each request. OCS China holds no
 * waybill unless told otherwise.
 */
const site = (lookup: () => Response, history: () => Response, china: (number: string) => Response = (number) => json(chinaMissing(number))) =>
  vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url).startsWith(OCS_CHINA_LOOKUP)) return china(askedOf(init));
    return String(url).startsWith(OCS_LOOKUP) ? lookup() : history();
  });
const asked = (fetcher: ReturnType<typeof site>) => fetcher.mock.calls.map(([url]) => String(url));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const rows = (result: ReturnType<typeof parseOcs>) => result.events!.map((event) => [event.local_time, event.stage, event.location, event.description]);

describe('OCS HTTP adapter', () => {
  it('reads the English history page and asks the lookup at the same time, through the supplied transport', async () => {
    const fetcher = site(() => html(toHistory(DELIVERED)), () => html(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new OcsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 1000-0000-0004 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url)).sort()).toEqual([ocsHistoryUrl(DELIVERED), ocsLookupUrl(DELIVERED)].sort());
    expect(ocsLookupUrl(DELIVERED)).toBe('https://www2.ocsworldwide.net/ExpTracking/cwbCheck.php?cwbno=100000000004');
    expect(ocsHistoryUrl(DELIVERED)).toBe('https://webcsw.ocs.co.jp/csw/ECSWG0201R00003P.do?cwbno=100000000004');
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
        headers: { 'Accept-Language': 'en', 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ocs-ana', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps an import’s wall clocks, its stations and the contracted delivery company’s scans, newest first', () => {
    const result = parseOcs(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered: Delivery Completed, Delivered', last_update: null, last_update_local: '2026-01-05T14:20:00',
      expected_delivery: null, weight_kg: 1.2, destination_country: 'JP' });
    expect(rows(result)).toEqual([
      ['2026-01-05T14:20:00', 'delivered', undefined, 'Delivered: Delivery Completed, Delivered'],
      ['2026-01-05T09:10:00', 'out_for_delivery', undefined, 'Status Updated by Delivery Contracted Company: Out for Delivery'],
      ['2026-01-04T19:45:00', 'in_transit', undefined, 'Status Updated by Delivery Contracted Company: In Transit'],
      ['2026-01-04T17:30:00', 'in_transit', undefined, 'Status Updated by Delivery Contracted Company: Pickup'],
      ['2026-01-04T13:15:00', 'in_transit', 'SAMPLE GATEWAY, JAPAN', 'Delivery Route Fix'],
      ['2026-01-04T13:15:00', 'in_transit', 'SAMPLE GATEWAY, JAPAN', 'Ready to Hand Over to Contracted Company'],
      ['2026-01-04T13:14:00', 'in_transit', 'SAMPLE GATEWAY, JAPAN', 'Arrived at Facility: Arrived at Service Center'],
      ['2026-01-04T12:40:00', 'in_transit', undefined, 'Released from Customs: Manifest Permission'],
      ['2026-01-04T12:40:00', 'customs', undefined, 'Importation Entry: Manifest Declaration'],
      ['2026-01-04T12:40:00', 'in_transit', 'SAMPLE GATEWAY, JAPAN', 'Arrived at Facility: Arrived at Warehouse'],
      ['2026-01-04T08:00:00', 'customs', undefined, 'Importation Entry: Manifest Declaration (Z)'],
      ['2026-01-04T01:10:00', 'in_transit', 'Example Hub Office, HONG KONG', 'In Transit'],
      ['2026-01-03T22:05:00', 'in_transit', 'TESTVILLE SVC, CHINA', 'In Transit'],
      ['2026-01-03T19:00:00', 'in_transit', 'TESTVILLE SVC, CHINA', 'Arrived at Facility: Arrived at Service Center'],
      ['2026-01-03T16:20:00', 'registered', undefined, 'Shipment Data Entry'],
      ['2026-01-03T15:55:00', 'accepted', undefined, 'Pickup'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.receiver_address).toBe('EXAMPLE KU');
    expect(viewerText(result)).not.toContain('EXAMPLE KU');
    // The shipper's place is not kept, nor is the slip number in the delivery memo.
    expect(JSON.stringify(result)).not.toMatch(/SAMPLE CITY|100000000004/);
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('reads an export still on its way, up to its flight', () => {
    const result = parseOcs(fixture('export'), EXPORT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Flight Departure',
      last_update_local: '2026-02-11T18:30:00', weight_kg: 2.4, destination_country: 'US' });
    expect(rows(result).slice(3, 7)).toEqual([
      ['2026-02-10T10:25:00', 'in_transit', undefined, 'Export Authorization'],
      ['2026-02-10T10:25:00', 'customs', undefined, 'Export Declaration: Declaration (MEC)'],
      ['2026-02-10T10:20:00', 'in_transit', 'SAMPLE GATEWAY, JAPAN', 'Arrived at Facility: Arrived at Warehouse'],
      ['2026-02-09T21:00:00', 'customs', undefined, 'Export Declaration: Preliminary Declaration(MEC)'],
    ]);
    expect(rows(parseOcs(fixture('export').replaceAll('09Feb2026', '9Feb2026'), EXPORT))[6]![0]).toBe('2026-02-09T21:00:00');
    expect(result.events!.at(-1)).toMatchObject({ stage: 'registered',
      description: 'Shipment Information entered at customer site: EDI: International : IEC' });
    expect(result.receiver_address).toBe('Exampleville');
    expect(JSON.stringify(result)).not.toMatch(/SAMPLE-SHI/);
  });

  it('names the delivery company the lookup hands the waybill to, beside OCS’s own history', async () => {
    const sagawa = await carrier(site(() => html(toSagawa(DELIVERED)), () => html(fixture('delivered')))).track({ number: DELIVERED });
    expect(sagawa).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'sagawa', delivery_tracking_number: DELIVERED });
    expect(sagawa.events).toHaveLength(16);
    expect(ocsRoute(toYamatoIntro(DELIVERED, '200000000004'), DELIVERED))
      .toEqual({ delivery_carrier: 'yamato', delivery_tracking_number: '200000000004' });
    expect(ocsRoute(toYamatoIntro(DELIVERED).replaceAll('&', '&amp;'), DELIVERED))
      .toEqual({ delivery_carrier: 'yamato', delivery_tracking_number: DELIVERED });
    expect(ocsRoute(toHistory(DELIVERED).replace(/URL=[^"]+/, `URL=https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${DELIVERED}`), DELIVERED))
      .toEqual({ delivery_carrier: 'yamato', delivery_tracking_number: DELIVERED });
    expect(ocsRoute(toHistory(DELIVERED), DELIVERED)).toEqual({});
  });

  it('hands over a waybill OCS’s page does not hold, when the lookup names the company and its number', async () => {
    const result = await carrier(site(() => html(toSagawa(UNKNOWN)), () => html(fixture('not-found')))).track({ number: UNKNOWN });
    expect(result).toEqual({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Handed over to Sagawa Express', last_update: null, expected_delivery: null,
      delivery_carrier: 'sagawa', delivery_tracking_number: UNKNOWN, summary_only: true, events: [] });
    // Without a company and a number of its shape, nothing is handed over.
    for (const lookup of [
      toSagawa('12345'),
      toYamatoIntro(UNKNOWN, '10999999980'),
      toYamatoIntro(UNKNOWN).replace(/COUrl=[^&]+/, 'COUrl=https%3A%2F%2Fexample.com%2Ftrack'),
      toHistory(UNKNOWN).replace(/URL=[^"]+/, `URL=https://example.com/track?no=${UNKNOWN}`),
    ]) {
      expect(ocsRoute(lookup, UNKNOWN), lookup).toEqual({});
      await expect(carrier(site(() => html(lookup), () => html(fixture('not-found')))).track({ number: UNKNOWN }))
        .rejects.toMatchObject({ kind: 'not_found' });
    }
  });

  it('asks a delivery company the lookup names for its own answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).startsWith(OCS_LOOKUP)) return html(toSagawa(DELIVERED));
      if (String(url).startsWith('https://webcsw.ocs.co.jp/')) return html(fixture('delivered'));
      return new Response('', { status: 500 });
    });
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'ocs-ana' }, { budgetMs: 5000 });
    expect(answer).toMatchObject({ carrier: 'ocs-ana', source: 'ocs-ana', result: { current_stage: 'delivered', delivery_carrier: 'sagawa' },
      handoff: { carrier: 'sagawa', number: DELIVERED, confirmed: false } });
  });

  it('keeps an unknown waybill, a browser check and a broken page apart', async () => {
    const lookup = (history: () => Response) => carrier(site(() => html(toHistory(UNKNOWN)), history)).track({ number: UNKNOWN });
    await expect(lookup(() => html(fixture('not-found')))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(() => html(changed('not-found', (page) => page
      .replace('No items were found for the search condition.', '条件に一致する情報がありません。'))))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(() => html(changed('not-found', (page) => page
      .replace('No items were found for the search condition.', 'The system is busy. Please try again later.'))))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://www.ocs.co.jp/' } }))).rejects.toMatchObject({ kind: 'transport' });
    const check = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    await expect(lookup(() => html(check))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('<html><body>OCS</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('leaves the history page’s answer without a delivery company when the lookup fails', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    for (const failed of [
      () => html('', { status: 404 }),
      () => html('', { status: 302, headers: { Location: 'https://www.ocs.co.jp/' } }),
      () => html('', { status: 503 }),
      () => html(check),
      () => html('<html><body>OCS</body></html>'),
      // A refresh for another waybill names no company for this one.
      () => html(toHistory('100000000011')),
      () => html(toYamatoIntro('100000000011')),
      () => { throw new TypeError('fetch failed'); },
    ]) {
      const result = await carrier(site(failed, () => html(fixture('delivered')))).track({ number: DELIVERED });
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(result).not.toHaveProperty('delivery_carrier');
      await expect(carrier(site(failed, () => html(fixture('not-found')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    }
  });

  it('waits for the lookup three seconds at most', async () => {
    const clock = fakeBudgetClock();
    const ended: Record<string, number> = {};
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => new Promise<Response>((resolve, reject) => {
      const page = String(url).startsWith(OCS_LOOKUP) ? 'lookup' : 'history';
      init!.signal!.addEventListener('abort', () => { ended[page] = performance.now(); reject(init!.signal!.reason as Error); }, { once: true });
      // The lookup hangs; the history page answers after half a second.
      if (page === 'history') setTimeout(() => { ended[page] = performance.now(); resolve(html(fixture('delivered'))); }, 500);
    }));
    const started = performance.now();
    const result = await clock.settle(carrier(fetcher).track({ number: DELIVERED }));
    expect(result).toMatchObject({ current_stage: 'delivered' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect({ history: ended.history! - started, lookup: ended.lookup! - started }).toEqual({ history: 500, lookup: 3000 });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s from the history page, during retrieval and recognition', async (status, kind) => {
      const fetcher = site(() => html(toHistory(DELIVERED)), () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    });

  it('counts a page only when it is about the waybill asked', async () => {
    expect(() => parseOcs(fixture('delivered'), '100000000011')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => ocsRoute(toHistory('100000000011'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => ocsRoute(toHistory(`${DELIVERED},100000000011`), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => ocsRoute(toYamatoIntro('100000000011'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The detail table names the waybill too.
    expect(() => parseOcs(changed('delivered', (page) => page.replace(/(<span id='0' \/>\s*)100000000004/, '$1100000000011')), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'OCS answered for another waybill' }));
    // Two shipments under one waybill are not one history.
    const twice = changed('delivered', (page) => page.replace(/(<!-- record start -->[\s\S]*?<!-- record end -->)/, '$1$1'));
    expect(() => parseOcs(twice, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    await expect(carrier(site(() => html(toHistory(DELIVERED)), () => html(fixture('delivered')))).track({ number: '100000000011' }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('rejects a changed page', () => {
    const firstScan = /(<!-- record start -->\s*<tr>\s*<td style="border-width:0px 0px 1px 0px;">[\s\S]*?<\/td>)/;
    for (const change of [
      (page: string) => page.replace('>Activity</td>', '>Event</td>'),
      (page: string) => page.replace('>Latest Tracking Record<', '>Latest<'),
      // A summary or a detail without its record.
      (page: string) => page.replace(/<!-- record start -->[\s\S]*?<!-- record end -->/, ''),
      (page: string) => page.replace(/(<span id='0' \/>\s*100000000004\s*<\/td>)[\s\S]*?<\/td>/, '$1'),
      // A scan with an extra cell, an impossible day or time, or no wording.
      (page: string) => page.replace(firstScan, '$1<td></td>'),
      (page: string) => page.replaceAll('05Jan2026', '32Jan2026'),
      (page: string) => page.replaceAll('14:20', '24:20'),
      (page: string) => page.replace(firstScan, '<!-- record start --><tr><td></td>')
        .replace('value="Delivery Completed100000000004, Delivered" style="width:230px;"', 'value="" style="width:230px;"'),
      (page: string) => page.replace('name="PCSWG0201RForm"', 'name="Other"'),
    ]) {
      expect(() => parseOcs(changed('delivered', change), DELIVERED), String(change)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => ocsRoute('<HEAD><META HTTP-EQUIV=refresh CONTENT="0;URL=https://[::1"></HEAD>', DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a scan’s wording without long digit runs or who took the shipment', () => {
    expect(ocsWording('Delivered', 'Delivery Completed100000000004, Delivered')).toBe('Delivered: Delivery Completed, Delivered');
    expect(ocsWording('Delivered', 'Delivered, received by Sample Person')).toBe('Delivered');
    expect(ocsWording('Arrived at Facility', 'Call 03-0000-0000')).toBe('Arrived at Facility: Call');
    expect(ocsWording('In Transit', 'In Transit')).toBe('In Transit');
    expect(ocsWording('', 'Memo only')).toBe('Memo only');
  });

  it('sends a read that failed to reach OCS once more, and never a reply', async () => {
    let failures = 1;
    const fetcher = site(() => html(toHistory(DELIVERED)), () => {
      if (failures-- > 0) throw new TypeError('fetch failed');
      return html(fixture('delivered'));
    });
    await expect(carrier(fetcher).track({ number: DELIVERED })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    const answered = site(() => html(toHistory(UNKNOWN)), () => html(fixture('not-found')));
    await expect(carrier(answered).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(asked(answered).sort()).toEqual([OCS_CHINA_LOOKUP, ocsHistoryUrl(UNKNOWN), ocsLookupUrl(UNKNOWN)].sort());
  });

  it('recognizes a known waybill, and asks nothing for a number OCS does not issue', async () => {
    const known = site(() => html(toHistory(DELIVERED)), () => html(fixture('delivered')));
    await expect(carrier(known).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
    const missing = site(() => html(toHistory(UNKNOWN)), () => html(fixture('not-found')));
    await expect(carrier(missing).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(missing).recognize!('1000000000')).resolves.toEqual({ known: false });
    expect(known).toHaveBeenCalledTimes(2);
    // A waybill neither Japan's page nor OCS China holds.
    expect(missing).toHaveBeenCalledTimes(3);
    const china = site(() => html(toHistory(CHINA)), () => html(fixture('not-found')), () => json(reply('china')));
    await expect(carrier(china).recognize!(CHINA)).resolves.toMatchObject({ known: true });
  });

  it('rejects numbers OCS does not issue, several waybills at once and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1000000000', '1000000000045', 'A0000000004', '100000000004,100000000011', '100000000004 100000000011']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeOcsNumber('2000-0000-005')).toBe(EXPORT);
  });
});

describe('OCS China', () => {
  const chinaRows = (result: ReturnType<typeof parseOcsChina>) => result.events!.map((event) =>
    [event.local_time, event.provider_code, event.stage, event.location, event.description]);
  const check = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

  it('reads its scans by their checkpoint codes, with their Chinese wording, wall clocks and stations', () => {
    const result = parseOcsChina(reply('china'), CHINA);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '货物已完成派送并签收', last_update: null, last_update_local: '2026-04-15T11:43:00', expected_delivery: null,
      receiver_address: '东京', destination_country: 'JP', events: expect.any(Array) });
    expect(chinaRows(result)).toEqual([
      ['2026-04-15T11:43:00', 'POD', 'delivered', undefined, '货物已完成派送并签收'],
      ['2026-04-15T07:52:00', 'DRV', 'out_for_delivery', undefined, '货物正在派送中'],
      ['2026-04-14T18:34:00', 'ARV', 'in_transit', undefined, '转运到达站点'],
      ['2026-04-14T17:02:00', 'DEP', 'in_transit', undefined, '货物已进入下一站转运中'],
      ['2026-04-14T11:26:00', 'FTP', 'in_transit', '东京, 日本', '货物已进入下一站转运中'],
      ['2026-04-14T11:25:00', 'ARV', 'in_transit', '东京, 日本', '转运到达站点'],
      ['2026-04-14T11:10:00', 'CTR', 'in_transit', '日本', '货物已获得通关许可并放行'],
      ['2026-04-14T11:10:00', 'ICI', 'customs', '日本', '快件信息已在目的地预申报'],
      ['2026-04-14T11:10:00', 'ARV', 'in_transit', '东京, 日本', '转运到达站点'],
      ['2026-04-13T22:44:00', 'AWB', 'in_transit', '深圳, 中国', '货物已操作完毕，准备进入下一站转运中'],
      ['2026-04-13T19:11:00', 'CKI', 'in_transit', '深圳, 中国', '快件已进入OCS站点'],
      ['2026-04-13T15:44:00', 'PKP', 'accepted', '深圳, 中国', '货物已从发件人处收取'],
      ['2026-04-07T18:56:00', 'EBC', 'registered', '深圳, 中国', '客户端电子信息已录入'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    // Oldest first, the reply reads the same.
    const payload = JSON.parse(reply('china')) as { data: { totalList: string }[] };
    payload.data[0]!.totalList = JSON.stringify((JSON.parse(payload.data[0]!.totalList) as unknown[]).reverse());
    expect(chinaRows(parseOcsChina(JSON.stringify(payload), CHINA))).toEqual(chinaRows(result));
  });

  it('reads the row it gives a waybill it does not hold as not found, only for the waybill asked', () => {
    expect(() => parseOcsChina(reply('china-not-found'), CHINA_MISSING)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOcsChina(reply('china-not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Another message without a scan, or beside the scans, is no answer.
    expect(() => parseOcsChina(reply('china-not-found').replace('未查询到检查点', '系统繁忙'), CHINA_MISSING))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const beside = JSON.parse(reply('china')) as { data: { totalList: string }[] };
    beside.data[0]!.totalList = JSON.stringify([...JSON.parse(beside.data[0]!.totalList) as unknown[], { cwbno: CHINA, comments: '未查询到检查点' }]);
    expect(() => parseOcsChina(JSON.stringify(beside), CHINA)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('counts only rows about the whole waybill asked, and not several shipments under it', () => {
    expect(() => parseOcsChina(reply('china'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'OCS China answered for another waybill' }));
    expect(() => parseOcsChina(reply('china'), CHINA.slice(1))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const payload = JSON.parse(reply('china')) as { status: string; data: Record<string, unknown>[] };
    // An item that names another waybill, whatever its rows say.
    expect(() => parseOcsChina(JSON.stringify({ ...payload, data: [{ ...payload.data[0], cwb_no: DELIVERED }] }), CHINA))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Rows about another waybill beside the asked one's are left out.
    const mixed = JSON.parse(payload.data[0]!.totalList as string) as Record<string, unknown>[];
    const other = { ...payload.data[0], cwb_no: null, totalList: JSON.stringify([...mixed, { ...mixed[0], id: 99, cwbno: DELIVERED, cptime: '2026-04-16 09:00' }]) };
    expect(parseOcsChina(JSON.stringify({ ...payload, data: [other] }), CHINA).events).toHaveLength(13);
    expect(() => parseOcsChina(JSON.stringify({ ...payload, data: [payload.data[0], payload.data[0]] }), CHINA))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'OCS China listed several shipments for this waybill' }));
    expect(() => parseOcsChina(JSON.stringify({ ...payload, data: [] }), CHINA)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps a browser check, a refusal and a changed reply apart from an unknown waybill', () => {
    expect(() => parseOcsChina(check, CHINA)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const payload = JSON.parse(reply('china')) as { status: string; data: Record<string, unknown>[] };
    const rows = JSON.parse(payload.data[0]!.totalList as string) as Record<string, unknown>[];
    const withRow = (row: Record<string, unknown>) => JSON.stringify({ ...payload, data: [{ ...payload.data[0], totalList: JSON.stringify([row, ...rows.slice(1)]) }] });
    expect(() => parseOcsChina(JSON.stringify({ ...payload, status: 'error', message: 'Busy' }), CHINA))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of [
      '<html><body>OCS</body></html>',
      '',
      reply('china').slice(0, 200),
      JSON.stringify({ status: 'ok', message: '' }),
      JSON.stringify([]),
      JSON.stringify({ ...payload, data: [{ ...payload.data[0], totalList: '[{' }] }),
      JSON.stringify({ ...payload, data: [{ ...payload.data[0], totalList: 42 }] }),
      withRow({ ...rows[0], cptime: '2026-02-30 11:43' }),
      withRow({ ...rows[0], cptime: '2026-04-15T11:43:00' }),
      withRow({ ...rows[0], intro: '' }),
      withRow({ ...rows[0], intro: 42 }),
      withRow({ ...rows[0], checkPoint: 'P O D' }),
    ]) {
      expect(() => parseOcsChina(body, CHINA), body.slice(0, 120)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('is never asked for a waybill Japan’s page holds or hands over', async () => {
    const china = vi.fn(() => json(reply('china')));
    await expect(carrier(site(() => html(toHistory(DELIVERED)), () => html(fixture('delivered')), china)).track({ number: DELIVERED }))
      .resolves.toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered: Delivery Completed, Delivered' });
    await expect(carrier(site(() => html(toSagawa(UNKNOWN)), () => html(fixture('not-found')), china)).track({ number: UNKNOWN }))
      .resolves.toMatchObject({ delivery_carrier: 'sagawa', summary_only: true });
    // An inconclusive answer, a rate limit or an outage from Japan's page stands.
    const busy = changed('not-found', (page) => page.replace('No items were found for the search condition.', 'The system is busy. Please try again later.'));
    await expect(carrier(site(() => html(toHistory(UNKNOWN)), () => html(busy), china)).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    for (const [status, kind] of [[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const) {
      await expect(carrier(site(() => html(toHistory(CHINA)), () => new Response('', { status }), china)).track({ number: CHINA }))
        .rejects.toMatchObject({ kind });
    }
    expect(china).not.toHaveBeenCalled();
  });

  it('answers with its history a waybill Japan’s page does not hold, through the supplied transport', async () => {
    const fetcher = site(() => html(toHistory(CHINA)), () => html(fixture('not-found')), () => json(reply('china')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new OcsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(CHINA))
      .resolves.toEqual(parseOcsChina(reply('china'), CHINA));
    const [, init] = fetcher.mock.calls.find(([url]) => String(url) === OCS_CHINA_LOOKUP)!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: 'numbers%5B%5D=366256104712',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        Referer: 'https://www.ocschina.com/Home/CargoTracking', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(OCS_CHINA_LOOKUP).toBe('https://www.ocschina.com/Home/QueryCwb');
    // OCS China's request alone trusts the intermediate its server leaves out, through the host's own fetcher.
    expect(init).toHaveProperty('dispatcher');
    expect(fetcher.mock.calls.filter(([url]) => String(url) !== OCS_CHINA_LOOKUP).every(([, other]) => !('dispatcher' in other!))).toBe(true);
    expect(recorder.step.mock.calls.map(([step]) => [step.step, step.outcome, step.fallbackFrom])).toEqual([
      ['direct', 'not_found', null], ['china', 'ok', 'direct']]);
    // The facade's answer is the carrier's.
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: CHINA, carrier: 'ocs-ana' }, { budgetMs: 5000 });
    expect(answer).toMatchObject({ carrier: 'ocs-ana', source: 'ocs-ana', result: { current_stage: 'delivered', last_status_text: '货物已完成派送并签收' } });
  });

  it('reads a waybill neither holds as not found', async () => {
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const fetcher = site(() => html(toHistory(CHINA_MISSING)), () => html(fixture('not-found')), () => json(reply('china-not-found')));
    await expect(new OcsTracker({ fetcher, recorder }).fetch(CHINA_MISSING)).rejects.toMatchObject({ kind: 'not_found', provider: 'OCS' });
    expect(recorder.step.mock.calls.map(([step]) => [step.step, step.outcome])).toEqual([['direct', 'not_found'], ['china', 'not_found']]);
  });

  it('answers a waybill Japan’s page fails to answer for, and keeps that failure when it does not hold it either', async () => {
    const failures: [() => Response, string][] = [
      [() => { throw new TypeError('fetch failed'); }, 'transport'],
      [() => new Response('', { status: 403 }), 'challenge'],
      [() => html(check), 'challenge'],
      [() => new Response('', { status: 404 }), 'transport'],
    ];
    for (const [failed, kind] of failures) {
      const holds = site(() => html(toHistory(CHINA)), failed, () => json(reply('china')));
      await expect(carrier(holds).track({ number: CHINA }), kind).resolves.toMatchObject({ current_stage: 'delivered', last_status_text: '货物已完成派送并签收' });
      expect(asked(holds).filter((url) => url === OCS_CHINA_LOOKUP)).toHaveLength(1);
      await expect(carrier(site(() => html(toHistory(CHINA)), failed)).track({ number: CHINA }), kind).rejects.toMatchObject({ kind, provider: 'OCS' });
    }
    // A page that failed to reach OCS twice, then OCS China.
    const unreachable = site(() => html(toHistory(CHINA)), () => { throw new TypeError('fetch failed'); }, () => json(reply('china')));
    await carrier(unreachable).track({ number: CHINA });
    expect(asked(unreachable).filter((url) => url.startsWith('https://webcsw.ocs.co.jp/'))).toHaveLength(2);
  });

  it('keeps Japan’s not-found when OCS China fails to answer', async () => {
    for (const failed of [
      () => new Response('', { status: 403 }),
      () => html(check),
      () => html('<html><body>OCS</body></html>'),
      () => new Response('', { status: 302, headers: { Location: 'https://www.ocschina.com/' } }),
      () => new Response('', { status: 500 }),
      () => { throw new TypeError('fetch failed'); },
    ]) {
      await expect(carrier(site(() => html(toHistory(CHINA)), () => html(fixture('not-found')), failed)).track({ number: CHINA }))
        .rejects.toMatchObject({ kind: 'not_found', provider: 'OCS' });
    }
  });

  it('leaves OCS China what a page that hangs twice leaves of the budget', async () => {
    const clock = fakeBudgetClock();
    const asks: Record<string, number[]> = {};
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      const page = String(url).startsWith(OCS_CHINA_LOOKUP) ? 'china' : String(url).startsWith(OCS_LOOKUP) ? 'lookup' : 'history';
      (asks[page] ??= []).push(performance.now());
      if (page === 'china') return Promise.resolve(json(reply('china')));
      return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason as Error); }, { once: true });
      });
    });
    const started = performance.now();
    await expect(clock.settle(carrier(fetcher).track({ number: CHINA }, { budgetMs: 20_000 }))).resolves.toMatchObject({ current_stage: 'delivered' });
    // Half of the budget, then half of the rest, and OCS China gets the last quarter.
    expect(asks.history!.map((at) => at - started)).toEqual([0, 10_000]);
    expect(asks.china!.map((at) => at - started)).toEqual([15_000]);
  });
});

describe('OCS status vocabulary', () => {
  it('records every wording seen with the stage it gives, and OCS China’s by its checkpoint code', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string }[]) {
      const staged = entry.code ? ocsChinaStage(entry.code, entry.wording) : ocsStage(entry.wording);
      expect(staged?.stage, `${entry.code ?? ''} ${entry.wording}`).toBe(entry.stage);
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase()), `${entry.code ?? ''} ${entry.wording}`).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'ocs-ana', providerCode: 'POD', description: '货物已完成派送并签收' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // A checkpoint code not seen is left to the shared rules, and the map does not read its wording as Japan's.
    expect(statusMapAnswer({ carrier: 'ocs-ana', providerCode: 'ZZZ', description: 'Delivered' })).toEqual({ kind: 'unknown' });
    expect(ocsChinaStage('ZZZ', 'Synthetic note')).toBeNull();
    expect(ocsChinaStage('', 'Synthetic note')).toBeNull();
    expect(statusMapAnswer({ carrier: 'ocs-ana', providerCode: null, description: 'Status Updated by Delivery Contracted Company: Pickup' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'ocs-ana', providerCode: null, description: 'Pickup' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'ocs-ana', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // A delivery company's scan the map does not know is read by its memo; its activity alone says nothing.
    expect(ocsStage('Status Updated by Delivery Contracted Company: Delivery attempted')).toMatchObject({ stage: 'failed_attempt' });
    expect(ocsStage('Status Updated by Delivery Contracted Company')).toBeNull();
    expect(ocsStage('Synthetic note')).toBeNull();
  });
});
