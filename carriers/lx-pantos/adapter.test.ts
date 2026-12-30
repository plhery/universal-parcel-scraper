import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PantosTracker } from './adapter.js';
import { normalizePantosNumber, pantosBody, pantosDetailRequest, pantosShipment, parsePantos } from './parser.js';
import { pantosStage, statusMap } from './status.js';

const NUMBER = 'PJP260065789';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(text(name));
const response = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const statuses = JSON.parse(text('../statuses.json')) as { entries: { code: string; wording: string; stage: string }[] };
const listed = () => fixture('list.json').body;
const scans = () => fixture('detail.json').body as Record<string, unknown>[];
const shipment = () => pantosShipment(listed(), NUMBER);
const replying = (...bodies: unknown[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const body of bodies) fetcher.mockResolvedValueOnce(response(body));
  return fetcher;
};

describe('LX Pantos tracker', () => {
  it('searches the number, then asks for the shipment it lists, with the supplied transport and budget', async () => {
    const fetcher = replying(text('list.json'), text('detail.json'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const result = await new PantosTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1' }).fetch(' pjp 2600-65789 ', { budgetMs: 4000 });
    expect(result.events).toHaveLength(10);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[listUrl, listInit], [detailUrl, detailInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(listUrl).toBe('https://www.epantos.com/eCommerce/action/portal.TrackingPopup.retreiveTrackingList');
    expect(JSON.parse(listInit.body as string)).toEqual({ quickNo: NUMBER, locale: 'en' });
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json; charset=UTF-8', Origin: 'https://www.epantos.com', 'User-Agent': 'SyntheticHost/1' } });
    expect(detailUrl).toBe('https://www.epantos.com/eCommerce/action/portal.TrackingPopup.retreiveTrackingListDtl');
    expect(JSON.parse(detailInit.body as string)).toEqual({ hblNo: NUMBER, mblNo: '88400026434', locale: 'en', expsBizTypeCd: 'PX' });
    expect(new Headers(listInit.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'lx-pantos', step: 'direct', outcome: 'ok' }));
  });

  it('reads the scans newest first on their wall clocks, with the courier that delivers the parcel', () => {
    const result = parsePantos(shipment(), scans());
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Destination Delivery', last_update: null, last_update_local: '2026-04-30T11:35:00', expected_delivery: null,
      receiver_name: 'NAWONSEOK', destination_country: 'KR', delivery_carrier: 'korea-post', delivery_tracking_number: '6094373183564' });
    expect(result.events!.map(event => [event.local_time, event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['2026-04-30T11:35:00', 'DLI', 'delivered', 'KOREA, REPUBLIC OF'],
      ['2026-04-29T16:11:00', 'FST', 'in_transit', null],
      ['2026-04-29T14:50:00', 'DCCC', 'customs', 'KOREA, REPUBLIC OF'],
      ['2026-04-29T14:50:00', 'DWHO', 'in_transit', 'KOREA, REPUBLIC OF'],
      ['2026-04-29T14:50:00', 'DWHI', 'in_transit', 'KOREA, REPUBLIC OF'],
      ['2026-04-28T16:15:00', 'ARR', 'in_transit', 'KOREA, REPUBLIC OF'],
      ['2026-04-28T13:35:00', 'DEP', 'in_transit', 'JAPAN'],
      ['2026-04-27T15:39:00', 'LWHO', 'in_transit', null],
      ['2026-04-27T13:39:00', 'LWHI', 'accepted', null],
      ['2026-04-27T13:22:00', 'CRT', 'registered', 'JAPAN'],
    ]);
    expect(result.events!.every(event => event.time === undefined)).toBe(true);
    // The tracker's "out for delivery" is the hand-over to the courier, a day before its delivery here.
    expect(result.events![1]).toMatchObject({ description: 'Handed over to the delivery carrier', original_description: 'Destination Out for delivery' });
    expect(statusMapAnswer({ carrier: 'lx-pantos', providerCode: 'FST', description: 'Destination Out for delivery' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('gives the consignee to the parcel\'s owner alone', () => {
    expect(viewerText(parsePantos(shipment(), scans()))).not.toContain('NAWONSEOK');
  });

  it('finds the shipment by the delivering courier\'s number too', () => {
    expect(pantosShipment(listed(), '6094373183564').hblNo).toBe(NUMBER);
  });

  it('hands off only to a courier whose rules offer the number', () => {
    const list = listed();
    list.list[0].trkrSvcCd = 'H';
    const result = parsePantos(pantosShipment(list, NUMBER), scans());
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBeUndefined();
    list.list[0].trkrSvcCd = 'E';
    list.list[0].refBlNoCnt = 2;
    expect(parsePantos(pantosShipment(list, NUMBER), scans()).delivery_tracking_number).toBeUndefined();
  });

  it.each([
    ['K', 'cj-logistics', '600012345678'], ['H', 'hanjin', '412345678905'], ['V', 'today-kr', '300000000008'],
  ])('hands a parcel of courier %s on to %s under its waybill', (code, carrier, waybill) => {
    const list = listed();
    Object.assign(list.list[0], { trkrSvcCd: code, refBlNo: waybill });
    const result = parsePantos(pantosShipment(list, NUMBER), scans());
    expect(result).toMatchObject({ delivery_carrier: carrier, delivery_tracking_number: waybill });
    expect(deliveryHandoff('lx-pantos', NUMBER, result)).toEqual({ carrier, number: waybill, basis: 'partner' });
  });

  it('passes the courier fields the search gives on to the detail request', () => {
    const list = listed();
    Object.assign(list.list[0], { carrSprCd: 'YMTD', wmDomCarr: 'QXP' });
    expect(pantosDetailRequest(pantosShipment(list, NUMBER))).toEqual({ hblNo: NUMBER, mblNo: '88400026434', locale: 'en',
      expsBizTypeCd: 'PX', carrSprCd: 'YMTD', wmDomCarr: 'QXP' });
  });

  it('reads an empty search as not found', async () => {
    expect(() => pantosShipment(pantosBody(text('not-found.json')), 'ZZQ000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = replying(text('not-found.json'));
    await expect(new PantosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('keeps the rate limit and other failures apart from a missing parcel', async () => {
    const limited = { header: { type: 'ERROR', message: 'Too Many Requests' } };
    expect(() => pantosBody(JSON.stringify(limited))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => pantosBody('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => pantosBody('<html>Error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => pantosBody('{"body":{"list":[]}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const status of [403, 429, 500, 503]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(limited, status));
      await expect(new PantosTracker({ fetcher }).fetch(NUMBER)).rejects.not.toMatchObject({ kind: 'not_found' });
    }
    const failedDetail = replying(text('list.json'));
    failedDetail.mockResolvedValueOnce(response(limited, 429));
    await expect(new PantosTracker({ fetcher: failedDetail }).fetch(NUMBER)).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes an express house bill its tracker lists, and not one it does not, nor a lookup that failed', async () => {
    const pantos = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(pantos(replying(text('list.json'), text('detail.json'))).recognize!(NUMBER, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, finished: true, lastActivityLocal: expect.any(String) });
    await expect(pantos(replying(text('not-found.json'))).recognize!(NUMBER, { budgetMs: 3000 })).resolves.toEqual({ known: false });
    const limited = vi.fn<typeof fetch>().mockResolvedValue(response({ header: { type: 'ERROR', message: 'Too Many Requests' } }, 429));
    await expect(pantos(limited).recognize!(NUMBER, { budgetMs: 3000 })).rejects.not.toMatchObject({ kind: 'not_found' });
    expect(recognitionAskedCarriers('PKR269990017')).toContain('lx-pantos');
    for (const number of ['PSEAPKR26999', 'PHC299999998']) expect(recognitionAskedCarriers(number), number).not.toContain('lx-pantos');
  });

  it('binds a master bill only when it names one shipment', () => {
    expect(pantosShipment(listed(), '88400026434').hblNo).toBe(NUMBER);
    const two = listed();
    two.list.push({ ...two.list[0], hblNo: 'PJP000000001', refBlNo: '', refBlNoList: '' });
    expect(() => pantosShipment(two, '88400026434')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(pantosShipment(two, NUMBER).hblNo).toBe(NUMBER);
    expect(() => pantosShipment(listed(), 'PJP000000001')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a parcel with a label alone from the search, without asking for its history', async () => {
    const list = fixture('list.json');
    Object.assign(list.body.list[0], { evntCd: 'CRT', currEvntCont1: undefined, currEvntDt: 'Apr 07, 2026 09:05' });
    const fetcher = replying(list);
    const result = await new PantosTracker({ fetcher }).fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Label Created', last_update_local: '2026-04-07T09:05:00',
      destination_country: 'KR' });
    expect(result.events).toEqual([{ local_time: '2026-04-07T09:05:00', description: 'Label Created', provider_code: 'CRT',
      location: 'KOREA, REPUBLIC OF', stage: 'registered', stage_source: 'carrier_map' }]);
  });

  it('gives the search\'s newest scan, as the history writes it, for a history without any', () => {
    expect(parsePantos(shipment(), []).events).toEqual([parsePantos(shipment(), scans()).events![0]]);
  });

  it('reads a listed shipment without a readable scan as listed without history', () => {
    for (const newest of [{ evntCd: 'NEW' }, { currEvntDt: 'soon' }, { evntCd: undefined }]) {
      const list = listed();
      Object.assign(list.list[0], newest);
      expect(() => parsePantos(pantosShipment(list, NUMBER), []), JSON.stringify(newest)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    }
  });

  it('rejects scans for another shipment or with unreadable clocks', () => {
    const edited = (edit: (rows: Record<string, unknown>[]) => void) => { const rows = scans(); edit(rows); return rows; };
    expect(() => parsePantos(shipment(), edited(rows => { rows[0]!.hblNo = 'PJP000000001'; }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePantos(shipment(), edited(rows => { Object.assign(rows[0]!, { eventDt: '20260230', evntDt: 'Feb 30, 2026' }); })))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'LX Pantos returned an unreadable scan clock (99999999 aaa 99, 9999)' }));
    expect(() => parsePantos(shipment(), edited(rows => { rows[0]!.evntDesc = ''; }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePantos(shipment(), { list: [] })).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a scan by the clock the page shows when the other is missing, and the newest by the search\'s', () => {
    const edited = (edit: (rows: Record<string, unknown>[]) => void) => { const rows = scans(); edit(rows); return parsePantos(shipment(), rows); };
    const whole = parsePantos(shipment(), scans());
    for (const missing of [null, undefined, '', '20260430']) {
      expect(edited(rows => { for (const row of rows) row.eventDt = missing; }), String(missing)).toEqual(whole);
    }
    expect(edited(rows => { Object.assign(rows[0]!, { eventDt: null, evntDt: null }); })).toEqual(whole);
  });

  it('leaves out a row without any clock, which could be a step still to come', () => {
    const rows = scans();
    Object.assign(rows.find(row => row.evntCd === 'ARR')!, { eventDt: null, evntDt: '' });
    const result = parsePantos(shipment(), [{ ...rows[0], evntCd: 'DOFF', evntDesc: 'Destination Local Office', eventDt: null, evntDt: null }, ...rows]);
    expect(result.events!.map(event => event.provider_code)).toEqual(scans().map(row => row.evntCd).filter(code => code !== 'ARR'));
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-04-30T11:35:00' });
    // With no dated row at all, the search's newest scan is the history.
    expect(parsePantos(shipment(), scans().slice(1).map(row => ({ ...row, eventDt: null, evntDt: null }))).events).toEqual([result.events![0]]);
  });

  it('classifies a code it does not map by the shared rules for its wording', () => {
    const rows = scans();
    Object.assign(rows[0]!, { evntCd: 'RTN', evntDesc: 'Returned to sender' });
    const result = parsePantos(shipment(), rows);
    expect(result.current_stage).toBe('returned');
    expect(result.current_stage_source).toMatch(/^wording:/);
    expect(pantosStage('ZZZZ', 'Something new')).toBeNull();
  });

  it('reads a row copied from the delivering carrier by its words, as its code stands for any other step', () => {
    const rows = scans().slice(0, 3);
    ['Export Scan', 'The package is at the clearing agency awaiting final release.', 'Shipper created a label, UPS has not received the package yet.']
      .forEach((evntDesc, index) => Object.assign(rows[index]!, { evntCd: 'ETC', evntDesc }));
    const result = parsePantos(shipment(), rows);
    expect(result.events!.map(event => [event.description, event.stage, event.stage_source])).toEqual([
      ['Export Scan', 'in_transit', 'carrier_map'],
      ['The package is at the clearing agency awaiting final release.', 'customs', 'carrier_map'],
      ['Shipper created a label, UPS has not received the package yet.', 'registered', 'carrier_map'],
    ]);
    expect(statusMap.stage('ETC', 'something else')).toBeUndefined();
    // The search gives such a newest scan without its words, so it can't stand in for a history.
    const listed = shipment();
    expect(() => parsePantos({ ...listed, row: { ...listed.row, evntCd: 'ETC' } }, [])).toThrow('without a scan');
  });

  it('rejects malformed input before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new PantosTracker({ fetcher }).fetch('PJP1,PJP2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(() => normalizePantosNumber('../x')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('suggests LX Pantos, beside the carriers sharing the shape, for an express house bill', () => {
    expect(detectCarrierMatch('pkr 2699 90017')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['purolator', 'lx-pantos', 'tnt-au'] });
    for (const number of ['PKR169990017', 'PKR26999001', 'PKR2699900170', 'PHC299999998', 'XKR269990017', 'P1R269990017']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('lx-pantos');
    }
  });

  it('maps every code in statuses.json', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording)).toBe(entry.stage);
      expect(pantosStage(entry.code, entry.wording)?.stage).toBe(entry.stage);
    }
  });
});
