import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/detect.js';
import { normalizeCarrierResult, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { BrtTracker, adapter, type BrtOriginLookup, type BrtRelabelLookup } from './adapter.js';
import { DPDTracker } from '../dpd/adapter.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { isBrtCarrierDepot } from './depot.js';
import { groupShipment, normalizeBrtNumber, parseBrt, partnerShipment, readBrt, stagedDpdLeg, withEstimate, withOnwardLeg, withOriginLeg } from './parser.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { classifyBrtStatus, isBrtClaim, startsBrtReturn, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { IndeterminateError, InvalidInputError, MaintenanceError, UpstreamNetworkError } from '../../core/errors/index.js';

const NUMBER = '99000000000002';
const OTHER = '99000000000003';
const SHIPMENT = '990000000001';
const html = readFileSync(new URL('./fixtures/history.html', import.meta.url), 'utf8');
const PARCEL_ID = '990991000000015';
const parcelPage = readFileSync(new URL('./fixtures/parcel-id.html', import.meta.url), 'utf8');
const parcelList = readFileSync(new URL('./fixtures/parcel-list.html', import.meta.url), 'utf8');
const notFoundPage = readFileSync(new URL('./fixtures/not-found.html', import.meta.url), 'utf8');
const negative = (number = NUMBER) => `<div id="box_tool_content"><div id="toolbar_sx"><h3>Rintraccia</h3></div><h3 class="separatore">Errori riscontrati</h3><div id="box_contenuti">TIS0868 Parcel Label number ${number} not found</div></div>`;
const changed = (page: string, fn: (document: ReturnType<typeof load>) => void) => { const $ = load(page); fn($); return $.html(); };
const edit = (fn: (document: ReturnType<typeof load>) => void) => changed(html, fn);
const response = (body = html) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { step() {}, lookup() {} } });
/** BRT's pages answer with `brt`; the DPD group's guest service signs a guest in and answers a parcel with `details`. */
const besideGuestService = (brt: () => Response, details: () => Response) => vi.fn<typeof fetch>(async (input) => {
  const url = String(input);
  if (url.startsWith('https://vas.brt.it/')) return brt();
  if (url.includes('firebaseinstallations')) return Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } });
  if (url.includes('firebaseremoteconfig')) return Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } }); // gitleaks:allow
  if (url.includes('/oauth/token')) return Response.json({ access_token: 'synthetic-access', expires_in: 3600 });
  return details();
});
// Each scan's instant, else its wall clock marked local, else its provider text.
const clocks = (events: ReturnType<typeof parseBrt>['events']) =>
  events!.map(event => event.time ?? (typeof event.local_time === 'string' ? `local ${event.local_time}` : event.provider_time_text));

describe('BRT direct tracking', () => {
  it('projects actual locker scans, Italian depot instants, cross-border local clocks and explicit kilogram weight', () => {
    const result = normalizeCarrierResult(parseBrt(html, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: '2026-01-16T21:07:00+01:00', delivered_at: '2026-01-16T21:07:00+01:00', weight_kg: 0.2 });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events).toHaveLength(7);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', description: 'Delivered', time: '2026-01-16T21:07:00+01:00', location: 'TEST DEPOT (990)' });
    expect(result.events?.[1]!.stage).toBe('ready_for_pickup');
    // BRT dates its delivery round by the day alone: the scan keeps that day, on no clock.
    expect(result.events?.[2]).toMatchObject({ stage: 'out_for_delivery', local_time: '2026-01-14' });
    expect(result.events?.[2]!.time).toBeUndefined(); expect(result.events?.[2]!.provider_time_text).toBeUndefined();
    // No copy of such a scan has its clock, which the catalog tells consumers.
    expect(JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).tracking).toMatchObject({ localClocks: true, dateOnlyScans: true });
    expect(result.events?.[5]!.stage).toBe('accepted');
    expect(result.events?.[6]!.stage).toBe('registered');
    // The Italian depot's scans are on Rome's clock; the depot abroad, named after a country on another clock, keeps wall clocks.
    expect(clocks(result.events)).toEqual(['2026-01-16T21:07:00+01:00', '2026-01-14T15:49:00+01:00', 'local 2026-01-14', '2026-01-14T08:32:00+01:00',
      'local 2026-01-13T21:00:00', 'local 2026-01-13T18:00:00', 'local 2026-01-10T14:57:00']);
    expect(result.events?.every(event => !event.provider_code)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    // An entry with a code is of the DPD leg, whose hand-over the scans before it stage.
    for (const entry of statuses.entries) if (!('code' in entry)) expect(classifyBrtStatus(entry.wording)?.stage).toBe(entry.stage);
    for (const word of ['constructor', 'toString', 'DELIVERY PLANNED', 'RETURN REQUESTED']) expect(classifyBrtStatus(word)).toBeUndefined();
  });

  it('binds the returned BRTcode, rejects ambiguous details and accepts only the supported format', () => {
    expect(normalizeBrtNumber('9900 0000 0000 02')).toBe(NUMBER);
    expect(normalizeBrtNumber(PARCEL_ID)).toBe(PARCEL_ID);
    for (const n of ['', '123', NUMBER + '00', NUMBER.slice(1), NUMBER + '?', 'ABC00000000000']) expect(() => normalizeBrtNumber(n)).toThrow(InvalidInputError);
    for (const body of [edit($ => $('.table_dati_spedizione tr').eq(1).children('td').last().text(OTHER)),
      edit($ => $('.table_dati_spedizione tr').eq(1).remove()),
      edit($ => $('.table_dati_spedizione tr').eq(1).clone().appendTo('.table_dati_spedizione')),
      edit($ => $('.table_dati_spedizione').clone().appendTo('body')),
      edit($ => $('.table_stato_dati').clone().appendTo('body'))]) {
      expect(() => parseBrt(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps shipment numbers separate from BRTcodes and binds the complete identifier', async () => {
    const shipmentHtml = edit($ => {
      const identity = $('.table_dati_spedizione tr').eq(1).children('td');
      identity.first().text('N. spedizione'); identity.last().text(SHIPMENT);
    });
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://vas.brt.it/vas/sped_det_show.hsm?lang=en');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ Nspediz: SHIPMENT,
        referer: 'sped_numspe_par.htm', RicercaNumeroSpedizione: 'Ricerca', lang: 'en' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return response(shipmentHtml);
    });
    expect(await adapter(environment(fetcher)).recognize!(SHIPMENT)).toEqual({ known: true, lastActivityAt: '2026-01-16T20:07:00.000Z', finished: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseBrt(shipmentHtml.replace(SHIPMENT, '990000000002'), SHIPMENT)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBrt(shipmentHtml.replace('N. spedizione', 'BRTcode'), SHIPMENT)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBrt(shipmentHtml + shipmentHtml, SHIPMENT)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBrt(negative(SHIPMENT), SHIPMENT)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => normalizeBrtNumber(SHIPMENT + '0')).toThrow(InvalidInputError);
    // A shipment number typed after BRT's name is asked as its twelve digits and bound to them.
    expect(await adapter(environment(fetcher)).recognize!(`BRT${SHIPMENT}`)).toEqual({ known: true, lastActivityAt: '2026-01-16T20:07:00.000Z', finished: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(normalizeBrtNumber(`brt ${SHIPMENT}`)).toBe(SHIPMENT);
    for (const n of [`BRT${SHIPMENT}0`, `BRT${SHIPMENT.slice(1)}`, `BRT${PARCEL_ID}`]) expect(() => normalizeBrtNumber(n)).toThrow(InvalidInputError);
  });

  it('follows a parcel ID through the parcel list that names it', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (fetcher.mock.calls.length === 1) {
        expect(String(url)).toBe('https://vas.brt.it/vas/sped_det_show.hsm?lang=en');
        expect(init?.method).toBe('POST');
        expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ referer: 'sped_numspe_par.htm', ChiSono: PARCEL_ID,
          ClienteMittente: '', DataInizio: '', DataFine: '', RicercaChiSono: 'Ricerca', lang: 'en' });
        return response(parcelPage);
      }
      expect(String(url)).toBe('https://vas.brt.it/vas/sped_colli_lista.htm?nspediz=990000000001&KSU=&SpeChkCde=123456789&AnnoSpedizione=2026&lang=en');
      expect(init?.method).toBeUndefined();
      return response(parcelList);
    });
    const result = normalizeCarrierResult(await new BrtTracker({ fetcher }).fetch(PARCEL_ID));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', weight_kg: 1 });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'failed_attempt', 'out_for_delivery',
      'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_SYNTHETIC|SpeChkCde|123456789|990000000001/);
  });

  it('reads a parcel list that masks each parcel ID but its last four digits', async () => {
    const masked = (id: string) => parcelList.replaceAll(`<td>${PARCEL_ID}</td>`, `<td>${id}</td>`);
    const read = (list: string) => new BrtTracker({ fetcher: vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(parcelPage)).mockResolvedValueOnce(response(list)) }).fetch(PARCEL_ID);
    await expect(read(masked(`${'*'.repeat(11)}${PARCEL_ID.slice(-4)}`))).resolves.toMatchObject({ current_stage: 'delivered' });
    // Other visible digits, another length or a wholly masked ID name another parcel.
    for (const id of [`${'*'.repeat(11)}0016`, `${'*'.repeat(12)}${PARCEL_ID.slice(-4)}`, '*'.repeat(15), `${'*'.repeat(12)}${PARCEL_ID.slice(-3)}`]) {
      await expect(read(masked(id))).rejects.toMatchObject({ kind: 'schema' });
    }
  });

  it('refuses a parcel ID its parcel list does not name, and never follows another shipment\'s list', async () => {
    const twice = (detail: string, list = parcelList) => vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(detail)).mockResolvedValueOnce(response(list));
    for (const [detail, list] of [
      [parcelPage, parcelList.replaceAll(PARCEL_ID, '990991000000016')],
      [parcelPage, parcelList.replace('ID collo cliente', 'Something else')],
      [parcelPage.replace('sped_colli_lista.htm?nspediz=990000000001', 'sped_colli_lista.htm?nspediz=990000000002'), parcelList],
      [parcelPage.replace('sped_colli_lista.htm', 'https://example.invalid/sped_colli_lista.htm'), parcelList],
      [parcelPage.replace('id="aColli"', 'id="aOther"'), parcelList],
    ]) {
      await expect(new BrtTracker({ fetcher: twice(detail!, list) }).fetch(PARCEL_ID)).rejects.toMatchObject({ kind: 'schema' });
    }
    expect(() => parseBrt(parcelPage, PARCEL_ID)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The parcel ID search gives its not-found reply without BRT's error code.
    const absent = vi.fn<typeof fetch>().mockResolvedValue(response(notFoundPage.replace('TIS0564 ', '')));
    await expect(new BrtTracker({ fetcher: absent }).fetch(PARCEL_ID)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(absent).toHaveBeenCalledTimes(1);
  });

  it("reads the barcode of a parcel's label as the parcel ID it opens with", async () => {
    const parcelId = '290991000000015';
    const label = '290991000000015998';
    const list = parcelList.replaceAll(PARCEL_ID, parcelId);
    expect(normalizeBrtNumber(label)).toBe(parcelId);
    expect(normalizeBrtNumber(`${label.slice(0, 15)} ${label.slice(15)}`)).toBe(parcelId);
    // Another check digit, length or opening is no label of BRT's.
    for (const n of ['290991000000015999', label.slice(0, 17), label + '0', '390991000000015996']) expect(() => normalizeBrtNumber(n)).toThrow(InvalidInputError);
    const answers = () => vi.fn<typeof fetch>().mockResolvedValueOnce(response(parcelPage)).mockResolvedValueOnce(response(list));
    const fetcher = answers();
    const result = normalizeCarrierResult(await new BrtTracker({ fetcher }).fetch(label));
    expect(Object.fromEntries(new URLSearchParams(String(fetcher.mock.calls[0]![1]?.body)))).toMatchObject({ ChiSono: parcelId, RicercaChiSono: 'Ricerca' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', canonical_tracking_number: parcelId });
    // The parcel ID itself is the number asked, and the list must name it.
    expect(await new BrtTracker({ fetcher: answers() }).fetch(parcelId)).not.toHaveProperty('canonical_tracking_number');
    const other = vi.fn<typeof fetch>().mockResolvedValueOnce(response(parcelPage)).mockResolvedValueOnce(response(parcelList));
    await expect(new BrtTracker({ fetcher: other }).fetch(label)).rejects.toMatchObject({ kind: 'schema' });
    expect(await adapter(environment(answers())).recognize!(label)).toMatchObject({ known: true, finished: true });
  });

  it('follows an EOB customer parcel ID through the same parcel search', async () => {
    const customerId = 'EOB99099199999999980';
    const list = parcelList.replace(`<td>${PARCEL_ID}</td></tr>`, `<td>${customerId}</td></tr>`);
    expect(normalizeBrtNumber('eob 9909 9199 9999 9998 0')).toBe(customerId);
    for (const n of [customerId.slice(0, -1), customerId + '0', 'EOC99099100000000015', 'EOB9909910000000001A']) {
      expect(() => normalizeBrtNumber(n)).toThrow(InvalidInputError);
    }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(parcelPage)).mockResolvedValueOnce(response(list));
    const result = await new BrtTracker({ fetcher }).fetch(customerId);
    expect(Object.fromEntries(new URLSearchParams(String(fetcher.mock.calls[0]![1]?.body)))).toMatchObject({ ChiSono: customerId, RicercaChiSono: 'Ricerca' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // The list must name this customer ID, and BRT's code-less negative stays inconclusive.
    const other = vi.fn<typeof fetch>().mockResolvedValueOnce(response(parcelPage)).mockResolvedValueOnce(response(parcelList));
    await expect(new BrtTracker({ fetcher: other }).fetch(customerId)).rejects.toMatchObject({ kind: 'schema' });
    const absent = vi.fn<typeof fetch>().mockResolvedValue(response(notFoundPage.replace('TIS0564 ', '')));
    await expect(new BrtTracker({ fetcher: absent }).fetch(customerId)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  });

  it('reads the shipment past a held-parcel record and a DPD link box', () => {
    const result = parseBrt(parcelPage, '990000000001');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', weight_kg: 1 });
    expect(result.events).toHaveLength(8);
    expect(() => parseBrt(parcelPage.replace('N. Giacenza', 'N. spedizione'), '990000000001'))
      .toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a shipment delivered back to its sender as returned', () => {
    const body = edit($ => {
      $('.table_stato_dati tr').eq(1).children('td').last().text('DELIVERED');
      $('.table_stato_dati tr').eq(2).children('td').last().text('RETURNED TO SENDER');
    });
    const result = parseBrt(body, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Delivered', last_update: '2026-01-16T21:07:00+01:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.slice(0, 2).map((event) => event.stage)).toEqual(['returned', 'exception']);
  });

  it('reads the scans after a return as the shipment on its way back, not as one still coming', () => {
    const back = parseBrt(edit($ => {
      $('.table_stato_dati tr').eq(1).children('td').last().text('ARRIVED AT DEPOT');
      $('.table_stato_dati tr').eq(2).children('td').last().text('DEPARTED');
      $('.table_stato_dati tr').eq(3).children('td').last().text('RETURNED TO SENDER');
      $('.table_stato_dati tr').eq(4).children('td').last().text('DEPARTED');
    }), NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'ARRIVED AT DEPOT' });
    expect(back.events!.slice(0, 4).map((event) => [event.stage, event.return_state])).toEqual([
      ['exception', 'under_way'], ['exception', 'under_way'], ['exception', 'under_way'], ['in_transit', undefined]]);
  });

  it('reads the patron saint\'s holiday on the way to the delivery depot as transit, not an attempt', () => {
    const held = parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').last().text('PATRONAL HOLIDAY')), NUMBER);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'PATRONAL HOLIDAY' });
    expect(held.events![0]).toMatchObject({ stage: 'in_transit', provider_status: 'PATRONAL HOLIDAY' });
  });

  it('reads bad weather holding the parcel up at a depot as transit', () => {
    const held = parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').last().text('Meteorological event')), NUMBER);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Meteorological event' });
    expect(held.events![0]).toMatchObject({ stage: 'in_transit', provider_status: 'Meteorological event' });
  });

  it('reads a shipment a public demonstration holds up as an exception, until a later scan moves it on', () => {
    const held = parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').last().text('TURMOIL')), NUMBER);
    expect(held).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'TURMOIL' });
    expect(held.events![0]).toMatchObject({ stage: 'exception', provider_status: 'TURMOIL' });
    const moved = parseBrt(edit($ => {
      $('.table_stato_dati tr').eq(1).children('td').last().text('ARRIVED AT DEPOT');
      $('.table_stato_dati tr').eq(2).children('td').last().text('TURMOIL');
    }), NUMBER);
    expect(moved).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moved.events![1]).toMatchObject({ stage: 'exception' });
  });

  it.each([
    ['LOCKER OUT OF ORDER', 'failed_attempt'], ['LOCKER NO SPACE AVAILABLE', 'failed_attempt'], ['CONSIGNEE CLOSED DOWN', 'failed_attempt'],
    ['REFUSED: GOODS NOT ORDERED', 'exception'], ['REFUSED FOR NO REASON', 'exception'], ['STRIKE', 'exception'],
    ['DAMAGE WARNING', 'exception'], ['Trans. settlement proposal', 'exception'], ['PARTIAL DELIVERY', 'in_transit'],
  ])('reads %s as %s', (label, stage) => {
    const read = parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').last().text(label)), NUMBER);
    expect(read).toMatchObject({ status: stage === 'in_transit' ? 'in_transit' : 'exception', current_stage: stage });
    expect(read.events![0]).toMatchObject({ stage, provider_status: label });
  });

  it('keeps a shipment delivered or returned when BRT files a claim on it afterwards', () => {
    const [damage, offer] = ['DAMAGE WARNING', 'TRANS. SETTLEMENT PROPOSAL'];
    const claimed = parseBrt(changed(parcelPage, $ => {
      const row = $('.table_stato_dati').first().find('tr').eq(1);
      for (const [day, label] of [['20.09.2026', damage], ['24.09.2026', offer]] as const) {
        const claim = row.clone();
        claim.children('td').first().text(day); claim.children('td').last().text(label);
        $('.table_stato_dati').first().find('tr').first().after(claim);
      }
    }), SHIPMENT);
    expect(claimed).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-09-04T12:38:00+02:00' });
    expect(claimed.events!.slice(0, 3)).toMatchObject([
      { provider_status: offer, stage: 'delivered', stage_source: 'none' }, { provider_status: damage, stage: 'delivered', stage_source: 'none' },
      { stage: 'delivered', time: '2026-09-04T12:38:00+02:00' },
    ]);
    expect(claimed.events![2]!.stage_source).not.toBe('none');
  });

  it('dates a shipment delivered in Italy on Rome\'s clock at each of BRT\'s depots, and its last update by the newest scan', () => {
    // Collected and delivered in Italy, in summer time.
    const result = parseBrt(parcelPage, SHIPMENT);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-09-04T12:38:00+02:00', delivered_at: '2026-09-04T12:38:00+02:00' });
    expect(result.last_update_local).toBeUndefined();
    expect(clocks(result.events)).toEqual(['2026-09-04T12:38:00+02:00', '2026-09-03T12:59:00+02:00', '2026-09-02T15:21:00+02:00', 'local 2026-09-02',
      '2026-09-02T08:32:00+02:00', '2026-09-01T21:00:00+02:00', '2026-09-01T18:00:00+02:00', '2026-08-27T14:31:00+02:00']);
    // On its way, the newest scan's instant is the last update, without a delivery.
    const moving = parseBrt(changed(parcelPage, $ => $('.table_stato_dati').first().find('tr').slice(1, 5).remove()), SHIPMENT);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-09-02T08:32:00+02:00' });
    expect(moving.last_update_local).toBeUndefined(); expect(moving.delivered_at).toBeUndefined();
  });

  it('holds back a delivery round BRT lists the day before, dated by its day alone, until that day', () => {
    // The parcel reached its delivering depot on the 2nd, and BRT already lists the next day's round.
    const page = changed(parcelPage, $ => {
      const rows = $('.table_stato_dati').first().find('tr');
      rows.eq(4).children('td').first().text('03.09.2026');
      rows.slice(1, 4).remove();
    });
    const before = parseBrt(page, SHIPMENT, undefined, Date.parse('2026-09-02T21:59:00Z'));
    expect(before).toMatchObject({ current_stage: 'in_transit', last_status_text: 'ARRIVED AT DEPOT', last_update: '2026-09-02T08:32:00+02:00',
      planned_events: [{ local_time: '2026-09-03', description: 'FOR DELIVERY', location: 'TEST DEPOT (991)', stage: 'out_for_delivery' }] });
    expect(before.events!.map(event => event.description)).not.toContain('FOR DELIVERY');
    // From midnight in Rome the round is the newest scan.
    const due = parseBrt(page, SHIPMENT, undefined, Date.parse('2026-09-02T22:00:00Z'));
    expect(due).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'FOR DELIVERY', last_update: null, last_update_local: '2026-09-03' });
    expect(due.planned_events).toBeUndefined();
    // Listed under the scan of the evening before, the round of a later day is still the newest; one of that same day is not.
    const under = (day: string) => changed(page, $ => {
      const rows = $('.table_stato_dati').first().find('tr');
      rows.eq(1).children('td').first().text(day);
      rows.eq(1).insertAfter(rows.eq(2));
    });
    expect(parseBrt(under('03.09.2026'), SHIPMENT, undefined, Date.parse('2026-09-03T08:00:00Z')))
      .toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'FOR DELIVERY', last_update_local: '2026-09-03' });
    expect(parseBrt(under('02.09.2026'), SHIPMENT, undefined, Date.parse('2026-09-03T08:00:00Z')))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'ARRIVED AT DEPOT' });
    // A page listing nothing else is a shipment BRT knows without a scan yet, with its round planned.
    const alone = changed(page, $ => $('.table_stato_dati').first().find('tr').slice(2).remove());
    expect(() => parseBrt(alone, SHIPMENT, undefined, Date.parse('2026-09-02T21:59:00Z'))).toThrowError(expect.objectContaining({ reason: 'listed',
      plannedEvents: [expect.objectContaining({ local_time: '2026-09-03', stage: 'out_for_delivery' })] }));
  });

  it('reads an out-of-home depot as one of BRT\'s in Italy, so its round listed the day before waits for midnight in Rome', () => {
    // A parcel for a BRT-fermopoint: the page names no arrival depot, and the delivering depot opens with OOH.
    const page = changed(parcelPage, $ => {
      const rows = $('.table_stato_dati').first().find('tr');
      rows.eq(4).children('td').first().text('03.09.2026');
      rows.slice(1, 4).remove();
      $('td').filter((_, node) => $(node).text() === 'Filiale di arrivo').next().text('');
    }).replaceAll('TEST DEPOT (991)', 'OOH TEST (991)');
    // The 3rd has begun at UTC+14 since 10:00Z on the 2nd, not yet in Rome.
    const before = parseBrt(page, SHIPMENT, undefined, Date.parse('2026-09-02T12:00:00Z'));
    expect(before).toMatchObject({ current_stage: 'in_transit', last_status_text: 'ARRIVED AT DEPOT', last_update: '2026-09-02T08:32:00+02:00',
      planned_events: [expect.objectContaining({ local_time: '2026-09-03', location: 'OOH TEST (991)', stage: 'out_for_delivery' })] });
    expect(before.events!.map(event => event.description)).not.toContain('FOR DELIVERY');
  });

  it('gives the last day to collect a parcel waiting at a BRT-fermopoint', () => {
    const page = (label: string, note = 'Collection available at BRT-fermopoint untill 31.12.2026') => changed(parcelPage, $ => {
      const rows = $('.table_stato_dati').first().find('tr');
      rows.eq(1).children('td').last().text(label);
      $('table.table_dati_spedizione').first().after(`<table class="table_dati_spedizione"><tbody><tr><td>ARRIVED AT BRT-fermopoint</td><td>
        ${note} </td></tr></tbody></table>`);
    });
    expect(parseBrt(page('ARRIVED AT BRT-fermopoint'), SHIPMENT)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_deadline: '2026-12-31' });
    // Once collected, or without a readable day, there is none.
    expect(parseBrt(page('COLLECTED AT BRT-fermopoint'), SHIPMENT)).not.toHaveProperty('pickup_deadline');
    expect(parseBrt(page('ARRIVED AT BRT-fermopoint', 'Collection available at BRT-fermopoint'), SHIPMENT)).not.toHaveProperty('pickup_deadline');
  });

  it('holds back a collection or departure BRT dates at the end of its round, after the lookup, until it is due', () => {
    expect(adapter(environment(vi.fn<typeof fetch>())).plannedScans).toBe(true);
    // Collected and sent on the 1st: BRT entered both scans before the hours that end their rounds, 18:00 and 21:00 in Rome.
    const page = changed(parcelPage, $ => $('.table_stato_dati').first().find('tr').slice(1, 6).remove());
    const at = (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
      try { return finishAdapterAnswer('brt', parseBrt(page, SHIPMENT), true); } finally { vi.useRealTimers(); }
    };
    const early = at('2026-09-01T12:20:00Z');
    expect(early.events!.map(event => event.description)).toEqual(['SHIPPING INFO SENT TO BRT']);
    expect(early).toMatchObject({ current_stage: 'registered', last_update: '2026-08-27T14:31:00+02:00' });
    // A clock a few minutes fast is no plan: the collection shows from 17:55, at its own instant.
    const collected = at('2026-09-01T15:55:00Z');
    expect(collected.events!.map(event => event.time)).toEqual(['2026-09-01T18:00:00+02:00', '2026-08-27T14:31:00+02:00']);
    expect(collected).toMatchObject({ current_stage: 'accepted', last_status_text: 'COLLECTED' });
    expect(at('2026-09-01T19:00:00Z')).toMatchObject({ current_stage: 'in_transit', last_status_text: 'DEPARTED', last_update: '2026-09-01T21:00:00+02:00' });
  });

  it('reads a collection BRT dates after the departure as a scan on the way', () => {
    const page = (day: string) => changed(parcelPage, $ => {
      const rows = $('.table_stato_dati').first().find('tr');
      rows.eq(7).children('td').first().text(day);
    });
    const stage = (day: string) => parseBrt(page(day), SHIPMENT).events!.find(event => event.description === 'COLLECTED')?.stage;
    expect(stage('01.09.2026')).toBe('accepted');
    expect(stage('02.09.2026')).toBe('in_transit');
  });

  it('keeps wall clocks at the DPD network\'s depots abroad and at places that are not BRT depots', () => {
    const at = (place: string) => parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').eq(2).text(place)), NUMBER);
    for (const place of ['DPD-XX IMPORT TEST (991)', 'DPD XX NORD (992)', 'DPD SAMPLE NORDICS (993)', 'DPD IRLANDA (994)',
      'SAMPLE REGNO UNITO (996)', 'PORTOGALLO/SPAGNA (997)', 'DPD STATI UNITI (998)', '', 'TEST DEPOT', 'TEST DEPOT (99)', 'TEST DEPOT (9900)']) {
      const result = at(place);
      expect(result, place).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-16T21:07:00' });
      expect(result.delivered_at, place).toBeUndefined();
      expect(result.events![0]!.time, place).toBeUndefined();
    }
    // A province's two letters are no country, and San Marino keeps Italy's clock.
    for (const place of ['NA-SAMPLETOWN (991)', 'SAMPLE S.G. TOWN (992)', 'SAN MARINO TEST (993)']) {
      expect(at(place), place).toMatchObject({ last_update: '2026-01-16T21:07:00+01:00', delivered_at: '2026-01-16T21:07:00+01:00' });
    }
  });

  it('dates scans at depots named after a country on Italy\'s clock, whichever of the two clocks BRT shows', () => {
    // Handed to a partner abroad: no arrival depot in Italy.
    const abroad = (place: string, date = '16.01.2026', clock = '21.07') => parseBrt(edit($ => {
      $('.table_dati_spedizione tr').last().remove();
      const first = $('.table_stato_dati tr').eq(1).children('td');
      first.eq(0).text(date); first.eq(1).text(clock); first.eq(2).text(place);
    }), NUMBER);
    for (const place of ['DPD-ROV-AUSTRIA (991)', 'DPD-ROV-GERMANIA (992)', 'BELGIO/LUSSEMBURGO (994)', 'FRANCIA SAMPLEVILLE (995)', 'GERMANY TEST (997)',
      'CHR-FR SAMPLE (998)', 'DPD AT TEST (999)', 'DPD PORTOGALLO SAMPLE (990)']) {
      expect(abroad(place), place).toMatchObject({ status: 'delivered', last_update: '2026-01-16T21:07:00+01:00', delivered_at: '2026-01-16T21:07:00+01:00' });
      expect(abroad(place, '16.07.2026').last_update, place).toBe('2026-07-16T21:07:00+02:00');
      // The hour the change from summer time repeats stays local.
      expect(abroad(place, '25.10.2026', '02.30'), place).toMatchObject({ last_update: null, last_update_local: '2026-10-25T02:30:00' });
    }
    // A depot naming a country on another clock, or one of several zones, keeps its wall clock.
    for (const place of ['DPD IRLANDA (991)', 'AUSTRIA/REGNO UNITO (992)', 'DPD FRANCIA PORTOGALLO (993)', 'SAMPLE RUSSIA (994)']) {
      expect(abroad(place), place).toMatchObject({ last_update: null, last_update_local: '2026-01-16T21:07:00' });
    }
    // Two letters that are no single-zone country's code, or one on another clock: "GE" is Genoa's and Georgia's.
    for (const place of ['DPD-GE IMPORT TEST (995)', 'DPD-XX TEST (996)', 'CHR-FR XY (997)', 'SAMPLE US (998)', 'NA-SAMPLETOWN (999)']) {
      expect(abroad(place), place).toMatchObject({ last_update: null, last_update_local: '2026-01-16T21:07:00' });
    }
  });

  it('keeps a delivery round in Italy a round, and one at a partner’s depot abroad that nothing else tells', () => {
    const round = (label: string, place: string, body = html) => parseBrt(changed(body, $ => {
      const first = $('.table_stato_dati tr').eq(1).children('td');
      first.eq(1).text(''); first.eq(2).text(place); first.eq(3).text(label);
    }), NUMBER);
    const words = (result: CarrierResult) => {
      const [scan] = result.events!;
      return scanTemplate('brt', { description: scan!.description!, stage: scan!.stage })?.id;
    };
    // No arrival depot in Italy, as for a parcel handed to a partner abroad.
    const unnamed = edit($ => $('.table_dati_spedizione tr').last().remove());
    for (const label of ['FOR DELIVERY', 'IN CONSEGNA']) {
      for (const [place, body] of [['TEST DEPOT (991)', html], ['DPD DE SAMPLE (990)', html], ['TEST DEPOT (991)', unnamed], ['CHR-FR SAMPLE (998)', unnamed]] as const) {
        const result = round(label, place, body);
        expect(result, `${label} ${place}`).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: label });
        expect(words(result), `${label} ${place}`).toBe('out_for_delivery');
      }
      const abroad = round(label, 'DPD DE SAMPLE (990)', unnamed);
      expect(abroad, label).toMatchObject({ current_stage: 'in_transit', last_status_text: label });
      expect(words(abroad), label).toBe('delivery_in_preparation');
    }
  });

  it('names the DPD network that delivers a parcel BRT sent abroad, under the DPD number its detail gives', () => {
    const DPD_NUMBER = '99000000000009';
    // No arrival depot in Italy, the parcel's DPD number, and BRT's copy of DPD's newest scan, dated alone.
    const sent = (place: string) => edit($ => {
      $('.table_dati_spedizione tr').last().remove();
      $('.table_dati_spedizione').append(`<tr><td class="bold">Parcel number dpd</td><td>${DPD_NUMBER}</td></tr>`);
      const first = $('.table_stato_dati tr').eq(1).children('td');
      first.eq(1).text(''); first.eq(2).text(place); first.eq(3).text('FOR DELIVERY');
    });
    const result = normalizeCarrierResult(parseBrt(sent('DPD DE SAMPLE (990)'), NUMBER));
    // BRT's FOR DELIVERY there is DPD's round of the day, listed before it starts; DPD's own scan tells the round.
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: null, delivery_carrier: 'dpd-de', delivery_tracking_number: DPD_NUMBER });
    expect(result.events?.[0]).toMatchObject({ description: 'FOR DELIVERY', stage: 'in_transit' });
    expect(deliveryHandoff('brt', NUMBER, result)).toEqual({ carrier: 'dpd-de', number: DPD_NUMBER, basis: 'partner' });
    for (const [place, network] of [['DPD-ROV-GERMANIA (991)', 'dpd-de'], ['DPD FR NORD (992)', 'dpd-fr'], ['DPD-ROV-AUSTRIA (993)', 'dpd-at'],
      ['DPD CHR SAMPLE (994)', 'chronopost']] as const) {
      const answer = normalizeCarrierResult(parseBrt(sent(place), NUMBER));
      expect(answer.delivery_carrier, place).toBe(network);
      expect(deliveryHandoff('brt', NUMBER, answer), place).toEqual({ carrier: network, number: DPD_NUMBER, basis: 'partner' });
    }
    // A depot naming no country, several, Italy, one without a DPD network (BRT's import depot at Genoa
    // reads as Georgia), or a depot that is not DPD's.
    for (const place of ['DPD XX NORD (991)', 'DPD FRANCIA PORTOGALLO (992)', 'DPD ITALIA (993)', 'DPD-GE IMPORT TEST (994)',
      'BELGIO/LUSSEMBURGO (995)', 'GERMANY TEST (996)', 'TEST DEPOT (997)', 'DPD CHRZANOW (998)']) {
      expect(parseBrt(sent(place), NUMBER).delivery_carrier, place).toBeUndefined();
    }
    // Several parcels, another number's shape, two DPD numbers, a delivery in Italy, or a parcel DPD brought to BRT.
    const page = sent('DPD DE SAMPLE (990)');
    for (const body of [page.replace('Colli: 1', 'Colli: 2'), page.replace(DPD_NUMBER, DPD_NUMBER.slice(1)),
      changed(page, $ => $('.table_dati_spedizione tr').last().clone().appendTo('.table_dati_spedizione')),
      changed(page, $ => $('.table_dati_spedizione').append('<tr><td class="bold">Filiale di arrivo</td><td>TEST DEPOT</td></tr>')),
      changed(page, $ => $('.table_stato_dati tr').last().children('td').eq(2).text('DPD SAMPLE (998)'))]) {
      const other = parseBrt(body, NUMBER);
      expect(other.delivery_carrier).toBeUndefined();
      expect(other.delivery_tracking_number).toBeUndefined();
    }
  });

  it('dates only the depot of origin of a shipment handed to a partner abroad', () => {
    // Without an arrival depot BRT delivers abroad, whatever its partner's depot is called.
    const result = parseBrt(edit($ => {
      $('.table_dati_spedizione tr').last().remove();
      $('.table_stato_dati tr').slice(1, 5).each((_, row) => { $(row).children('td').eq(2).text('SAMPLE PARTNER (990)'); });
      $('.table_stato_dati tr').slice(5).each((_, row) => { $(row).children('td').eq(2).text('TEST ORIGIN (991)'); });
    }), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-16T21:07:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(clocks(result.events)).toEqual(['local 2026-01-16T21:07:00', 'local 2026-01-14T15:49:00', 'local 2026-01-14', 'local 2026-01-14T08:32:00',
      '2026-01-13T21:00:00+01:00', '2026-01-13T18:00:00+01:00', '2026-01-10T14:57:00+01:00']);
  });

  it('keeps a clock the change to or from summer time repeats or skips as a local time', () => {
    const at = (date: string, clock: string) => parseBrt(edit($ => {
      const first = $('.table_stato_dati tr').eq(1).children('td');
      first.eq(0).text(date); first.eq(1).text(clock);
    }), NUMBER);
    for (const [date, clock, local] of [['25.10.2026', '02.30', '2026-10-25T02:30:00'], ['29.03.2026', '02.30', '2026-03-29T02:30:00']] as const) {
      const result = at(date, clock);
      expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: local });
      expect(result.delivered_at).toBeUndefined();
    }
    expect(at('25.10.2026', '01.59').last_update).toBe('2026-10-25T01:59:00+02:00');
    expect(at('25.10.2026', '03.00').last_update).toBe('2026-10-25T03:00:00+01:00');
    expect(at('29.03.2026', '03.00').last_update).toBe('2026-03-29T03:00:00+02:00');
    expect(at('5.11.2026', '9.30').last_update).toBe('2026-11-05T09:30:00+01:00');
  });

  it('reads the shipment number after the two digits of its year when the fourteen digits are no BRTcode', async () => {
    const now = new Date().getUTCFullYear();
    const dated = (year: number) => `${year % 100}${SHIPMENT}`;
    const shipmentPage = (year: number) => edit($ => {
      const identity = $('.table_dati_spedizione tr').eq(1).children('td');
      identity.first().text('N. spedizione'); identity.last().text(SHIPMENT);
      $('#box_tool_content').append(`<a id="aColli" href="sped_colli_lista.htm?nspediz=${SHIPMENT}&KSU=&SpeChkCde=123456789&AnnoSpedizione=${year}">Colli</a>`);
    });
    const pages = (number: string, page: string) => vi.fn<typeof fetch>(async (url) =>
      response(String(url).includes(`brtCode=${number}`) ? negative(number) : page));
    for (const year of [now, now - 1]) {
      const fetcher = pages(dated(year), shipmentPage(year));
      expect(await new BrtTracker({ fetcher }).fetch(dated(year))).toEqual(parseBrt(shipmentPage(year), SHIPMENT));
      expect(Object.fromEntries(new URLSearchParams(String(fetcher.mock.calls[1]![1]?.body)))).toMatchObject({ Nspediz: SHIPMENT });
    }
    // The same shipment number in another year, a page that names no year and a shipment BRT does not find leave BRT's negative.
    const unknown = '<div id="box_tool_content"><h3 class="separatore">Errori riscontrati</h3><div id="box_contenuti">TIS0564 Shipment not found or still being processed in our systems. '
      + 'Correct the entered parameter or wait and then repeat the search</div></div>';
    for (const page of [shipmentPage(now - 1), shipmentPage(now).replace('AnnoSpedizione', 'Anno'), unknown]) {
      await expect(new BrtTracker({ fetcher: pages(dated(now), page) }).fetch(dated(now))).rejects.toMatchObject({ kind: 'not_found' });
    }
    // An outage of the second page is no negative, and no other pair of digits asks for it.
    const outage = vi.fn<typeof fetch>(async (url) => String(url).includes('brtCode') ? response(negative(dated(now))) : new Response('', { status: 500 }));
    await expect(new BrtTracker({ fetcher: outage }).fetch(dated(now))).rejects.toMatchObject({ kind: 'indeterminate' });
    const other = pages(dated(now - 2), shipmentPage(now - 2));
    await expect(new BrtTracker({ fetcher: other }).fetch(dated(now - 2))).rejects.toMatchObject({ kind: 'not_found' });
    expect(other).toHaveBeenCalledTimes(1);
    // Recognition reads it too.
    expect(await adapter(environment(pages(dated(now), shipmentPage(now)))).recognize!(dated(now))).toMatchObject({ known: true });
  });

  it('reads a code BRT labelled again on the page of the BRTcode the DPD group files it under', async () => {
    const pages = (alias: string) => vi.fn<typeof fetch>(async (url) => response(String(url).includes(`brtCode=${OTHER}`) ? alias : negative()));
    const relabeled = vi.fn<BrtRelabelLookup>(async () => OTHER);
    const result = await new BrtTracker({ fetcher: pages(html.replaceAll(NUMBER, OTHER)), relabeled }).fetch(NUMBER, { budgetMs: 10_000 });
    expect(relabeled).toHaveBeenCalledTimes(1);
    expect(relabeled.mock.calls[0]![0]).toBe(NUMBER);
    expect(relabeled.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    expect(result).toEqual(parseBrt(html.replaceAll(NUMBER, OTHER), OTHER));
    // A code neither knows and a BRTcode BRT does not know either leave BRT's negative.
    for (const [lookup, alias] of [[async () => null, html], [async () => OTHER, negative(OTHER)]] as const) {
      await expect(new BrtTracker({ fetcher: pages(alias), relabeled: vi.fn<BrtRelabelLookup>(lookup) }).fetch(NUMBER))
        .rejects.toMatchObject({ kind: 'not_found' });
    }
    // While the group's service cannot be read, nobody has said whether BRT labelled the code again: tracking and recognition say so.
    const beside = (status: number) => adapter(environment(besideGuestService(() => response(negative()), () => new Response('', { status }))));
    await expect(beside(503).track({ number: NUMBER, postcode: null })).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(beside(503).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(beside(404).track({ number: NUMBER, postcode: null })).rejects.toMatchObject({ kind: 'not_found', provider: 'BRT' });
    const slow = vi.fn<BrtRelabelLookup>(() => new Promise((resolve) => { setTimeout(() => resolve(OTHER), 60); }));
    await expect(new BrtTracker({ fetcher: pages(html), relabeled: slow }).fetch(NUMBER, { budgetMs: 40 })).rejects.toMatchObject({ kind: 'budget' });
    // Any other answer is BRT's own.
    const found = vi.fn<BrtRelabelLookup>();
    await new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response()), relabeled: found }).fetch(NUMBER);
    await expect(new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(notFoundPage)), relabeled: found }).fetch(NUMBER)).rejects.toThrow();
    expect(found).not.toHaveBeenCalled();
  });

  it('reports only the scoped matching TIS0868 parcel-label negative', () => {
    expect(() => parseBrt(negative(), NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [negative(OTHER), negative().replace('TIS0868', 'TIS0000'), negative().replace('Errori riscontrati', 'Maintenance'),
      negative().replace('box_tool_content', 'hidden'), negative() + negative(), '<html>Parcel not found</html>',
      edit($ => $('.table_stato_dati').remove())]) {
      expect(() => parseBrt(body, NUMBER)).toThrow();
      expect(() => parseBrt(body, NUMBER)).not.toThrowError(expect.objectContaining({ kind: 'not_found' }));
    }
  });

  it('reads BRT\'s not-found-or-processing reply as an unknown shipment, never as absence in tracking', async () => {
    for (const number of [SHIPMENT, NUMBER, PARCEL_ID]) {
      expect(() => parseBrt(notFoundPage, number)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    }
    const fetcher = vi.fn<typeof fetch>(async () => new Response(Buffer.from(notFoundPage, 'latin1'),
      { headers: { 'Content-Type': 'text/html; charset=ISO-8859-1' } }));
    await expect(adapter(environment(fetcher)).track({ number: SHIPMENT, postcode: null }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(adapter(environment(fetcher)).recognize!(SHIPMENT)).resolves.toEqual({ known: false });
    const page = (fn: (document: ReturnType<typeof load>) => void) => { const $ = load(notFoundPage); fn($); return $.html(); };
    for (const body of [notFoundPage.replace('TIS0564', 'TIS0565'), notFoundPage.replace('TIS0564 ', ''), notFoundPage.replace('still being processed', 'being processed'),
      notFoundPage.replace('Errori riscontrati</label>', 'Avviso</label>'), notFoundPage.replace('box_tool_content', 'hidden'),
      page($ => $('#box_contenuti td').append(' Try again tomorrow')), page($ => $('#box_contenuti').clone().appendTo('#box_tool_content')),
      notFoundPage.replace('</body>', `${html}</body>`), notFoundPage + notFoundPage]) {
      expect(() => parseBrt(body, SHIPMENT)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
    }
  });

  it('reads a missing shipment as a BRTcode BRT has not processed yet, and asks its partners', async () => {
    const missing = negative().replace(/TIS0868[^<]*/, 'TIS0734 Spedizione mancante o errata');
    expect(missing).toContain('TIS0734');
    expect(() => parseBrt(missing, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    const chronopost = vi.fn<BrtOriginLookup>(async () => { throw new Error('unknown'); });
    await expect(new BrtTracker({ fetcher: vi.fn<typeof fetch>(async () => response(missing)), origins: { chronopost } }).fetch(NUMBER))
      .rejects.toMatchObject({ provider: 'BRT', reason: 'portal_not_found' });
    expect(chronopost).toHaveBeenCalledTimes(1);
    // Recognition says no "unknown" for it, which Peek would leave alone for a day.
    await expect(adapter(environment(vi.fn<typeof fetch>(async () => response(missing)))).recognize!(NUMBER)).rejects.toMatchObject({ reason: 'portal_not_found' });
    // Other identifiers, another code and a notice under another heading stay inconclusive.
    for (const [body, number] of [[missing, SHIPMENT], [missing, PARCEL_ID], [missing.replace('TIS0734', 'TIS0735'), NUMBER], [missing.replace('Errori riscontrati', 'Avviso'), NUMBER]] as const) {
      expect(() => parseBrt(body, number)).toThrow();
      expect(() => parseBrt(body, number)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
    }
  });

  it('does not promote older dated delivery when the newest clock or wording is unresolved', () => {
    for (const [date, clock] of [['', ''], ['31.02.2026', ''], ['31.02.2026', '25.00'], ['16.01.2026', '09.99'], ['Tomorrow', 'Any time']] as const) {
      const result = parseBrt(edit($ => {
        const first = $('.table_stato_dati tr').eq(1).children('td');
        first.eq(0).text(date); first.eq(1).text(clock); first.eq(3).text('NEW PROVIDER STATUS');
        $('.table_stato_dati tr').eq(2).children('td').last().text('DELIVERED');
      }), NUMBER);
      expect(result).toMatchObject({ status: 'unknown', last_status_text: 'NEW PROVIDER STATUS', last_update: null });
      expect(result.current_stage).toBeUndefined(); expect(result.last_update_local).toBeUndefined(); expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.provider_time_text).toBe([date, clock].filter(Boolean).join(' ') || undefined);
      expect(result.events?.[0]!.local_time).toBeUndefined();
    }
    const delivered = parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').eq(1).text('')), NUMBER);
    expect(delivered.status).toBe('delivered'); expect(delivered.last_update).toBeNull(); expect(delivered.delivered_at).toBeUndefined();
    expect(delivered.last_update_local).toBe('2026-01-16'); expect(delivered.events?.[0]!.local_time).toBe('2026-01-16');
  });

  it('keeps native newest-first position, equal clocks and repeated scans without inventing codes', () => {
    const body = edit($ => {
      const row = $('.table_stato_dati tr').eq(1);
      row.clone().insertAfter(row);
      $('.table_stato_dati tr').eq(2).children('td').last().text('FOR DELIVERY');
      row.clone().insertAfter($('.table_stato_dati tr').eq(2));
    });
    const result = parseBrt(body, NUMBER);
    expect(result.status).toBe('delivered');
    expect(result.events?.slice(0, 3).map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'delivered']);
  });

  it('rejects incomplete or oversized scan tables and bounds retained history', () => {
    for (const body of [edit($ => $('.table_stato_dati tr').first().children('td').last().text('Different heading')),
      edit($ => $('.table_stato_dati tr').eq(1).children('td').last().remove()),
      edit($ => $('.table_stato_dati tr').eq(1).children('td').last().text('')),
      edit($ => $('.table_stato_dati').append('<tr><td>x</td></tr>'.repeat(502)))]) {
      expect(() => parseBrt(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseBrt(edit($ => $('.table_stato_dati tr').slice(1).remove()), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const many = edit($ => $('.table_stato_dati').append($('.table_stato_dati tr').eq(1).prop('outerHTML')!.repeat(120)));
    expect(parseBrt(many, NUMBER).events).toHaveLength(100);
  });

  it('names the sender without the province or country the page writes after a no-break space', () => {
    const from = (text: string) => parseBrt(edit($ => $('td').filter((_, cell) => $(cell).text() === 'Mittente').next().text(text)), NUMBER).sender_name;
    expect(parseBrt(html, NUMBER).sender_name).toBe('SAMPLE SHOP');
    expect(from('\n\u00a0SAMPLE SHOP\u00a0E\n')).toBe('SAMPLE SHOP');
    expect(from('\u00a0SAMPLE SHOP\u00a0')).toBe('SAMPLE SHOP');
    expect(from('SAMPLE SHOP SL')).toBe('SAMPLE SHOP SL');
    for (const nobody of ['', '\n', '\u00a0\u00a0MI', '-']) expect(from(nobody), nobody).toBeUndefined();
  });

  it('retains only positive, unambiguous explicit kilogram weights of a single-parcel shipment', () => {
    const goods = (text: string) => parseBrt(edit($ => $('.table_dati_spedizione tr').eq(5).children('td').last().text(text)), NUMBER);
    for (const weight of ['0', '-1', 'NaN', '100001', '1 lb', '0,2 Peso (kg): 0,3']) {
      expect(goods(`PACCHI Colli: 1 Peso (kg): ${weight}`).weight_kg).toBeUndefined();
    }
    expect(goods('PACCHI Colli: 1 Peso (kg): 1.25 Volume m³: 0.5').weight_kg).toBe(1.25);
    // The declared weight is the whole shipment's: several parcels, or no count, give none.
    for (const text of ['PACCHI Colli: 3 Peso (kg): 7,5 Volume m³: 0,2', 'PACCHI Peso (kg): 1.25 Volume m³: 0.5',
      'PACCHI Colli: 1 Colli: 1 Peso (kg): 1.25']) {
      expect(goods(text).weight_kg, text).toBeUndefined();
    }
  });

  it('retrieves the exact linked public event page in one bounded request without credentials or postcode', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(`https://vas.brt.it/vas/sped_det_new.htm?brtCode=${NUMBER}&lang=en`);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'manual' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).has('cookie')).toBe(false);
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      expect(init?.body).toBeUndefined();
      return response();
    });
    expect(await adapter(environment(fetcher)).track({ number: NUMBER, postcode: 'PRIVATE_SYNTHETIC_POSTCODE' })).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recognizes matching history, ranked by its instants but not by local clocks, and propagates outages', async () => {
    const positive = vi.fn<typeof fetch>().mockResolvedValue(response());
    const instance = adapter(environment(positive));
    expect(await instance.recognize!('unsupported')).toEqual({ known: false }); expect(positive).not.toHaveBeenCalled();
    expect(await instance.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-01-16T20:07:00.000Z', finished: true });
    // Without an arrival depot in Italy, only the depot of origin is on Rome's clock.
    const abroad = vi.fn<typeof fetch>().mockResolvedValue(response(edit($ => $('.table_dati_spedizione tr').last().remove())));
    expect(await adapter(environment(abroad)).recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-16T21:07:00', finished: true });
    const absent = besideGuestService(() => response(negative()), () => new Response('', { status: 404 }));
    expect(await adapter(environment(absent)).recognize!(NUMBER)).toEqual({ known: false });
    const outage = vi.fn<typeof fetch>().mockResolvedValue(response('<html>Unavailable</html>'));
    await expect(adapter(environment(outage)).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('decodes the legacy page encoding while rejecting unknown encodings', async () => {
    const body = html.replaceAll('TEST DEPOT', 'TEST DÉPÔT');
    const latin = vi.fn<typeof fetch>().mockResolvedValue(new Response(Buffer.from(body, 'latin1')));
    expect((await new BrtTracker({ fetcher: latin }).fetch(NUMBER)).events?.[0]!.location).toBe('TEST DÉPÔT (990)');
    const changed = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-16' } }));
    await expect(new BrtTracker({ fetcher: changed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('classifies HTTP failures without treating generic 404/410 or redirects as parcel absence', async () => {
    for (const [status, kind] of [[302, 'indeterminate'], [404, 'indeterminate'], [410, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(negative(), { status }));
      await expect(new BrtTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    // While its tracker is down, BRT sends every page to a notice.
    const notice = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'manutenzione_new.htm' } }));
    await expect(new BrtTracker({ fetcher: notice }).fetch(NUMBER)).rejects.toBeInstanceOf(MaintenanceError);
    // Another redirect names its page, not its query, so an outage's notice can be told from a missing page.
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: '/web/avviso.htm?brtCode=1' } }));
    await expect(new BrtTracker({ fetcher: moved }).fetch(NUMBER)).rejects.toThrow('HTTP 302 to vas.brt.it/web/avviso.htm');
    const missing = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(new BrtTracker({ fetcher: missing }).fetch(NUMBER)).rejects.toThrow(/unavailable: HTTP 404$/);
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(1_000_001)));
    await expect(new BrtTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    expect(oversized).toHaveBeenCalledTimes(1);
  });

  it('preserves caller cancellation and rejects responses arriving after a fractional lookup budget', async () => {
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(response());
    await expect(new BrtTracker({ fetcher: immediate }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new BrtTracker({ fetcher: immediate }).fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const controller = new AbortController();
    const waiting = vi.fn<typeof fetch>(async (_url, init) => {
      await new Promise((_resolve, reject) => { init?.signal?.throwIfAborted(); init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }); });
      return response();
    });
    const active = new BrtTracker({ fetcher: waiting }).fetch(NUMBER, { signal: controller.signal }); controller.abort();
    await expect(active).rejects.toMatchObject({ kind: 'transport' }); expect(waiting).toHaveBeenCalledTimes(1);
    const late = vi.fn<typeof fetch>(async () => { await new Promise(resolve => setTimeout(resolve, 35)); return response(); });
    await expect(new BrtTracker({ fetcher: late }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'budget' });
    expect(late).toHaveBeenCalledTimes(1);
  });
});

describe('BRT recognition', () => {
  const asked = (number: string, countryHint: string | null) =>
    recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'brt');

  it('asks BRT about twelve digits from Italy beside the others, and from elsewhere once they miss them', () => {
    // Synthetic: twelve digits are FedEx's numbers too, which readers abroad hold far more often.
    expect(asked('099999999990', 'IT')).toMatchObject({ countryMatch: 'home' });
    expect(asked('099999999990', 'IT')).not.toHaveProperty('lastResort');
    expect(asked('099999999990', 'DE')).toMatchObject({ outsideCountry: true, lastResort: true });
    expect(asked('099999999990', null)).not.toHaveProperty('lastResort');
  });

  it('still asks BRT about fourteen and fifteen digits from abroad beside the others, which it often delivers for DPD', () => {
    expect(asked('08999999999999', 'DE')).not.toHaveProperty('lastResort');
    expect(asked('089999999999999', 'DE')).not.toHaveProperty('lastResort');
  });

  it('puts BRT first for its parcel IDs of fifteen digits opening 089, 166 or 179, though one in ten passes FedEx\'s check digit', () => {
    // Synthetic: 089999999999990, 179999999999992 and 178999999999993 pass the GS1 check digit FedEx's fifteen digits carry.
    expect(detectCarrierMatch('089999999999990')).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['brt'] });
    expect(detectCarrierMatch('089999999999990').candidates.slice(0, 2)).toEqual(['brt', 'fedex']);
    expect(recognitionAskedCarriers('089999999999990', { countryHint: 'CH' })[0]).toBe('brt');
    expect(detectCarrierMatch('089999999999984')).toMatchObject({ preferred: ['brt'] });
    expect(detectCarrierMatch('089999999999984').candidates).not.toContain('fedex');
    for (const number of ['179999999999992', '179999999999990', '166999999999999']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ preferred: ['brt'] });
      expect(recognitionAskedCarriers(number, { countryHint: 'CH' })[0], number).toBe('brt');
    }
    // Elsewhere FedEx's check digit still leads, and fifteen digits that fail it leave BRT's in catalog order.
    expect(detectCarrierMatch('178999999999993')).toMatchObject({ preferred: ['fedex'] });
    expect(detectCarrierMatch('178999999999993').candidates[0]).toBe('fedex');
    expect(detectCarrierMatch('178999999999990').preferred).toEqual([]);
  });
});

describe('BRT in Italian', () => {
  // The fixture's history with each scan labelled as given, newest first.
  const labelled = (...labels: string[]) => edit($ => $('.table_stato_dati tr').slice(1).each((index, row) => {
    $(row).children('td').last().text(labels[index]!);
  }));
  const ENGLISH = ['COLLECTED AT BRT-fermopoint', 'ARRIVED AT BRT-fermopoint', 'FOR DELIVERY', 'ARRIVED AT DEPOT', 'DEPARTED', 'COLLECTED', 'SHIPPING INFO SENT TO BRT'];
  const ITALIAN = ['RITIRATA AL BRT-fermopoint', 'ARRIVATA AL BRT-fermopoint', 'IN CONSEGNA', 'ARRIVATA IN FILIALE', 'PARTITA', 'RITIRATA', 'DATI SPEDIZ. TRASMESSI A BRT'];
  const english = labelled(...ENGLISH);
  const italian = labelled(...ITALIAN);
  const unworded = (result: CarrierResult) => ({ ...result, last_status_text: undefined,
    events: result.events!.map(event => ({ ...event, description: undefined, provider_status: undefined })) });
  const languageOf = (url: unknown, init?: RequestInit) => new URL(String(url)).searchParams.get('lang') ?? new URLSearchParams(String(init?.body)).get('lang');

  it('reads the Italian page as it reads the English one', () => {
    const fromEnglish = parseBrt(english, NUMBER);
    const fromItalian = parseBrt(italian, NUMBER);
    expect(unworded(fromItalian)).toEqual(unworded(fromEnglish));
    expect(fromEnglish).toMatchObject({ status: 'delivered', last_status_text: 'Delivered' });
    expect(fromItalian).toMatchObject({ status: 'delivered', last_status_text: 'Consegnata' });
    expect(fromItalian.events!.map(event => event.provider_status)).toEqual(ITALIAN);
    for (const [en, it] of [['NOTICE OF ATTEMPTED DELIVERY', 'Destin.Assente:LASCIATO AVVISO'], ['UNKNOWN/INCOMPLETE CONSIGNEE', 'DESTINATAR.SCONOSC./INCOMPLETO'],
      ['TURMOIL', 'MANIFESTAZIONE PUBBLICA'], ['Redirect to BRT-fermopoint', 'REINDIRIZZATA A BRT-fermopoint']]) {
      expect(unworded(parseBrt(labelled(it!, ...ITALIAN.slice(1)), NUMBER))).toEqual(unworded(parseBrt(labelled(en!, ...ENGLISH.slice(1)), NUMBER)));
    }
    const returned = parseBrt(labelled('CONSEGNATA', 'RESO MITTENTE', ...ITALIAN.slice(2)), NUMBER);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Consegnata' });
  });

  it('reads a redirect to a BRT-fermopoint after a missed delivery as in transit, in either language', () => {
    for (const redirect of ['Redirect to BRT-fermopoint', 'REINDIRIZZATA A BRT-fermopoint']) {
      const result = parseBrt(labelled(redirect, 'NOTICE OF ATTEMPTED DELIVERY', ...ENGLISH.slice(2)), NUMBER);
      expect(result, redirect).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
      expect(result.events!.slice(0, 2).map(event => event.stage), redirect).toEqual(['in_transit', 'failed_attempt']);
    }
  });

  it('asks for the Italian page for an Italian reader and for the English one otherwise', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => response(languageOf(url, init) === 'it' ? italian : english));
    const instance = adapter(environment(fetcher));
    for (const [language, asked] of [['it', 'it'], ['it-IT', 'it'], ['de', 'en'], [null, 'en']] as const) {
      fetcher.mockClear();
      const result = await instance.track({ number: NUMBER, postcode: null, language });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(String(fetcher.mock.calls[0]![0])).toBe(`https://vas.brt.it/vas/sped_det_new.htm?brtCode=${NUMBER}&lang=${asked}`);
      expect(result.last_status_text).toBe(asked === 'it' ? 'Consegnata' : 'Delivered');
    }
    const shipmentPage = (page: string) => changed(page, $ => {
      const identity = $('.table_dati_spedizione tr').eq(1).children('td');
      identity.first().text('N. spedizione'); identity.last().text(SHIPMENT);
    });
    const posts = vi.fn<typeof fetch>(async (url, init) => response(shipmentPage(languageOf(url, init) === 'it' ? italian : english)));
    expect(await adapter(environment(posts)).track({ number: SHIPMENT, postcode: null, language: 'it' })).toMatchObject({ last_status_text: 'Consegnata' });
    const [url, init] = posts.mock.calls[0]!;
    expect(String(url)).toBe('https://vas.brt.it/vas/sped_det_show.hsm?lang=it');
    expect(new URLSearchParams(String(init?.body)).get('lang')).toBe('it');
  });

  it('asks again in English when the Italian page has a label the map cannot read', async () => {
    const unread = labelled('NUOVO EVENTO SINTETICO', ...ITALIAN.slice(1));
    const fetcher = vi.fn<typeof fetch>(async (url, init) => response(languageOf(url, init) === 'it' ? unread : english));
    expect(await adapter(environment(fetcher)).track({ number: NUMBER, postcode: null, language: 'it' })).toEqual(parseBrt(english, NUMBER));
    expect(fetcher.mock.calls.map(([url, init]) => languageOf(url, init))).toEqual(['it', 'en']);
    // Without the English page, the Italian one stands.
    const failing = vi.fn<typeof fetch>(async (url, init) => languageOf(url, init) === 'it' ? response(unread) : new Response('', { status: 503 }));
    expect(await adapter(environment(failing)).track({ number: NUMBER, postcode: null, language: 'it' })).toEqual(parseBrt(unread, NUMBER));
  });

  it("reads the labels of BRT's legend of its events, without the English page", async () => {
    const stages: Record<string, string> = { 'CONSEGNATA PARZIALMENTE': 'in_transit', 'RESO AL MITTENTE': 'exception', 'IN GIACENZA': 'exception',
      'RIFIUTA:NON RICEVE C/ASSEGNO': 'exception', 'DESTINATARIO CHIUSO': 'failed_attempt', 'FERMA PER CONTROLLI DOGANALI': 'customs',
      'DA RITIRARE AL PARCEL SHOP': 'ready_for_pickup', 'NEVICATA ECCEZIONALE': 'in_transit', SCIOPERO: 'exception' };
    for (const [label, stage] of Object.entries(stages)) {
      const page = labelled(label, ...ITALIAN.slice(2), ITALIAN.at(-1)!);
      const fetcher = vi.fn<typeof fetch>(async () => response(page));
      const result = await adapter(environment(fetcher)).track({ number: NUMBER, postcode: null, language: 'it' });
      expect(result.events![0], label).toMatchObject({ stage, provider_status: label });
      expect(fetcher.mock.calls.map(([url, init]) => languageOf(url, init))).not.toContain('en');
    }
    expect(startsBrtReturn('RESO AL MITTENTE')).toBe(true);
    expect(isBrtClaim('PREAVVISO DI DANNO')).toBe(true);
  });

  it('reads the Italian page\'s negative and its not-found-or-processing reply as it reads the English ones', () => {
    const negativeInItalian = negative().replace(`Parcel Label number ${NUMBER} not found`, `Parcel label number ${NUMBER} non trovato`);
    expect(() => parseBrt(negativeInItalian, NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBrt(negativeInItalian.replaceAll(NUMBER, OTHER), NUMBER)).not.toThrowError(expect.objectContaining({ kind: 'not_found' }));
    const processing = notFoundPage.replace('Shipment not found or still being processed in our systems. Correct the entered parameter or wait and then repeat the search',
      'Spedizione non trovata oppure ancora in elaborazione nei nostri sistemi. Correggere il parametro immesso oppure attendere e ripetere successivamente la ricerca');
    for (const number of [SHIPMENT, NUMBER, PARCEL_ID]) {
      expect(() => parseBrt(processing, number)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    }
    expect(() => parseBrt(processing.replace('TIS0564 ', ''), PARCEL_ID)).toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
    expect(() => parseBrt(processing.replace('TIS0564 ', ''), SHIPMENT)).not.toThrowError(expect.objectContaining({ reason: 'portal_not_found' }));
  });

  it('lets a scan labelled in one language take over the row stored with the other\'s label', () => {
    const policy = sameInstantIdentityPolicy('brt', { supportsScanMatching: true })!;
    const scan = (event: CarrierEvent) => ({ stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: '' });
    const fromEnglish = parseBrt(english, NUMBER).events!.map(scan);
    const fromItalian = parseBrt(italian, NUMBER).events!.map(scan);
    for (const [index, row] of fromEnglish.entries()) {
      expect(fromItalian.filter(incoming => policy.matches!(incoming, row)), String(index)).toEqual([fromItalian[index]]);
      expect(fromEnglish.filter(incoming => policy.matches!(incoming, fromItalian[index]!)), String(index)).toEqual([row]);
    }
    expect(policy.matches!({ ...fromItalian[4]!, location: 'OTHER DEPOT (992)' }, fromEnglish[4]!)).toBe(false);
    expect(policy.matches!(fromItalian[4]!, { ...fromEnglish[4]!, providerCode: 'X1' })).toBe(false);
  });

  it('lets a scan from BRT\'s page and the DPD group\'s copy of it, less than a minute apart, share one row', () => {
    const policy = sameInstantIdentityPolicy('brt', { supportsScanMatching: true })!;
    expect(policy.matchWithinMinute).toBe(true);
    // The page dates the missed delivery to the minute at its depot; the group's guest service, which answers while
    // BRT's tracker is down, to the second under DPD's code and without a place.
    const page = { stage: 'failed_attempt', description: 'MANCATA CONSEGNA', location: 'TEST DEPOT (990)', providerCode: '' };
    const group = { stage: 'failed_attempt', description: 'Unsuccessful delivery attempt', location: '', providerCode: 'UNSUCCESSFUL_DELIVERY_ATTEMPT' };
    expect(policy.matches!(page, group)).toBe(true);
    expect(policy.matches!(group, page)).toBe(true);
    for (const other of [{ ...group, stage: 'in_transit' }, { ...group, location: 'TEST DEPOT (990)' }, { ...group, providerCode: 'X1' }, { ...group, providerCode: '' }]) {
      expect(policy.matches!(page, other), JSON.stringify(other)).toBe(false);
    }
    expect(policy.matches!({ ...page, providerCode: 'DELIVERED' }, group)).toBe(false);
    expect(policy.matches!({ ...page, stage: '' }, { ...group, stage: '' })).toBe(false);
  });
});

describe('BRT origin legs', () => {
  const scan = (description: string, clock: string, stage?: string): CarrierEvent => ({ description, ...(stage ? { stage } : {}),
    ...(clock.length > 19 ? { time: clock } : { local_time: clock }) });
  const brt = (events: CarrierEvent[], status: CarrierResult['status'] = 'in_transit'): CarrierResult => ({ status,
    current_stage: events[0]!.stage, last_status_text: events[0]!.description, last_update: events[0]!.time ?? null,
    ...(events[0]!.local_time ? { last_update_local: events[0]!.local_time } : {}), events });
  const partner = (...events: CarrierEvent[]): CarrierResult => ({ status: 'in_transit', current_stage: 'in_transit',
    last_status_text: events[0]!.description, last_update: events[0]!.time ?? null, history_truncated: true, events });
  const descriptions = (result: CarrierResult) => result.events!.map(event => event.description);
  const preAdvice = (clock: string) => scan('SHIPPING INFO SENT TO BRT', clock, 'registered');

  it('names the partner of a shipment whose oldest scan is at its import depot', () => {
    const at = (row: number, location: string) => readBrt(edit($ => $('.table_stato_dati tr').eq(row).children('td').eq(2).text(location)), NUMBER);
    const from = (location: string) => at(-1, location).partner;
    expect(from('CHR-FR SAMPLE (998)')).toBe('chronopost');
    expect(from('DPD SAMPLE (990)')).toBe('dpd');
    expect(from('DPD-ROV-SAMPLE (991)')).toBe('dpd');
    expect(from('DPD-COLISSIMO (999)')).toBe('dpd');
    for (const location of ['TEST DEPOT (990)', 'DPDSAMPLE (990)', 'SAMPLE DPD (990)', '']) expect(from(location), location).toBeNull();
    expect(at(1, 'DPD SAMPLE (990)').partner).toBeNull();
  });

  it('reads BRT\'s collection from a partner that brought the parcel from abroad as its hand-over, in transit', () => {
    const stages = (result: CarrierResult) => result.events!.map(event => event.stage);
    // Collected, and still at the partner's import depot.
    const collected = (origin: string) => parseBrt(edit($ => {
      $('.table_stato_dati tr').slice(1, 6).remove();
      $('.table_stato_dati tr').slice(1).each((_, row) => { $(row).children('td').eq(2).text(origin); });
    }), NUMBER);
    for (const origin of ['CHR-FR SAMPLE (998)', 'DPD SAMPLE (990)', 'DPD-COLISSIMO (999)']) {
      expect(collected(origin), origin).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'COLLECTED' });
      expect(stages(collected(origin)), origin).toEqual(['in_transit', 'registered']);
      expect(stages(parseBrt(edit($ => $('.table_stato_dati tr').slice(5).each((_, row) => { $(row).children('td').eq(2).text(origin); })), NUMBER)), origin)
        .toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    }
    // Wherever BRT records the collection: the partner accepted the parcel abroad.
    expect(stages(parseBrt(edit($ => {
      $('.table_stato_dati tr').slice(1, 6).remove();
      $('.table_stato_dati tr').last().children('td').eq(2).text('DPD SAMPLE (990)');
    }), NUMBER))).toEqual(['in_transit', 'registered']);
    // Collected in a shipment that starts at one of BRT's own depots, or at a depot only a later scan names a partner at, it is the acceptance.
    expect(collected('TEST ORIGIN (991)')).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(stages(parseBrt(html, NUMBER)).slice(-2)).toEqual(['accepted', 'registered']);
    expect(stages(parseBrt(edit($ => $('.table_stato_dati tr').eq(1).children('td').eq(2).text('DPD SAMPLE (990)')), NUMBER)).slice(-2))
      .toEqual(['accepted', 'registered']);
    // The partner's leg comes below BRT's hand-over.
    const leg = withOriginLeg(collected('DPD SAMPLE (990)'), { status: 'in_transit', events: [
      { description: 'Sample transit', stage: 'in_transit', time: '2026-01-12T20:00:00Z' },
      { description: 'Sample intake', stage: 'accepted', time: '2026-01-12T08:00:00Z' }] });
    expect(leg.events!.map(event => [event.description, event.stage])).toEqual([['COLLECTED', 'in_transit'], ['Sample transit', 'in_transit'],
      ['Sample intake', 'accepted'], ['SHIPPING INFO SENT TO BRT', 'registered']]);
  });

  it('gives no place to a depot named by carriers alone, and lets the scans stored there keep their rows', () => {
    const page = (origin: string) => edit($ => $('.table_stato_dati tr').slice(5).each((_, row) => { $(row).children('td').eq(2).text(origin); }));
    const result = readBrt(page('DPD-COLISSIMO (999)'), NUMBER);
    expect(result.partner).toBe('dpd');
    expect(result.result.events!.map(event => event.location)).toEqual([...Array(4).fill('TEST DEPOT (990)'), undefined, undefined, undefined]);
    // Its clocks stay wall clocks, as at the partner's other depots that name no country.
    expect(clocks(result.result.events).slice(-2)).toEqual(['local 2026-01-13T18:00:00', 'local 2026-01-10T14:57:00']);
    for (const place of ['DPD-COLISSIMO (999)', 'DPD COLISSIMO (999)', ' GLS-BRT (999) ']) expect(isBrtCarrierDepot(place), place).toBe(true);
    for (const place of ['DPD IRLANDA (991)', 'CHR-FR SAMPLE (998)', 'DPD-ROV-AUSTRIA (991)', 'DPDSAMPLE (990)', 'TEST DEPOT (990)', 'DPD-COLISSIMO', 'DPD', '']) {
      expect(isBrtCarrierDepot(place), place).toBe(false);
      expect(parseBrt(page(place), NUMBER).events!.at(-1)!.location, place).toBe(place || undefined);
    }
    // What an earlier release stored: the scans at that depot as its place, the collection as the acceptance.
    const policy = sameInstantIdentityPolicy('brt', { supportsScanMatching: true })!;
    expect(policy).toMatchObject({ storedSources: ['brt'], requireProviderCode: false, matchEachScan: true, matchWallClock: true });
    const scan = (event: CarrierEvent) => ({ stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: '' });
    const scans = result.result.events!.map(scan);
    const stored = parseBrt(page('DPD-COLISSIMO (999)'), NUMBER).events!.map(scan).map((row, index) =>
      index < 4 ? row : { ...row, location: 'DPD-COLISSIMO (999)', stage: row.description === 'COLLECTED' ? 'accepted' : row.stage });
    expect(stored.slice(-2).map(row => row.stage)).toEqual(['accepted', 'registered']);
    for (const [index, row] of stored.entries()) {
      expect(scans.filter(incoming => policy.matches!(incoming, row)), String(index)).toEqual([scans[index]]);
    }
    // Another scan, another stage, a place kept or a stored place that is a town is no such row.
    const [handover, data] = scans.slice(-2) as [ReturnType<typeof scan>, ReturnType<typeof scan>];
    const row = stored.at(-2)!;
    for (const other of [{ ...row, description: 'DEPARTED' }, { ...row, stage: 'registered' }, { ...row, location: 'TEST DEPOT (990)' }]) {
      expect(policy.matches!(handover, other)).toBe(false);
    }
    expect(policy.matches!({ ...handover, stage: 'accepted' }, { ...row, stage: 'in_transit' })).toBe(false);
    expect(policy.matches!({ ...handover, location: 'TEST DEPOT (990)' }, row)).toBe(false);
    expect(policy.matches!(data, { ...stored.at(-1)!, stage: 'accepted' })).toBe(false);
  });

  it('puts the partner\'s scans before BRT\'s first scan beyond its shipping data under BRT\'s, in time order', () => {
    const result = withOriginLeg(brt([scan('DEPARTED', '2026-01-13T21:00:00+01:00', 'in_transit'), scan('COLLECTED', '2026-01-13T18:00:00+01:00', 'accepted'),
      preAdvice('2026-01-12T18:02:00+01:00')]), partner(scan('Sample notice', '2026-01-14T19:00:00+01:00'), scan('Sample transit', '2026-01-13T15:58:00+01:00'),
      scan('Sample sort', '2026-01-12T18:11:00+01:00'), scan('Sample preparation', '2026-01-12T07:45:00+01:00')));
    expect(descriptions(result)).toEqual(['DEPARTED', 'COLLECTED', 'Sample transit', 'Sample sort', 'SHIPPING INFO SENT TO BRT', 'Sample preparation']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'DEPARTED', last_update: '2026-01-13T21:00:00+01:00' });
    expect(result.history_truncated).toBeUndefined();
  });

  it('takes the partner\'s status while BRT has only the shipping data and the partner has scanned the parcel since', () => {
    const result = withOriginLeg(brt([preAdvice('2026-01-12T10:10:00')], 'pending'),
      partner(scan('Sample on its way', '2026-01-17T00:53:00+01:00'), scan('Sample handed over', '2026-01-12T15:50:00Z')));
    // BRT's wall clock cannot be placed among the partner's instants and stays last.
    expect(descriptions(result)).toEqual(['Sample on its way', 'Sample handed over', 'SHIPPING INFO SENT TO BRT']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Sample on its way', last_update: '2026-01-17T00:53:00+01:00' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.history_truncated).toBeUndefined();
    // Shipping data sent after the partner's last scan keeps BRT's status.
    const sent = withOriginLeg(brt([preAdvice('2026-01-12T18:02:00+01:00')], 'pending'), partner(scan('Sample preparation', '2026-01-12T07:45:00+01:00')));
    expect(descriptions(sent)).toEqual(['SHIPPING INFO SENT TO BRT', 'Sample preparation']);
    expect(sent).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: '2026-01-12T18:02:00+01:00' });
  });

  it('stages the DPD scans DPD\'s own map leaves without one, in the leg before BRT', () => {
    const unstagedSummary = (result: CarrierResult) => { const copy = { ...result }; delete copy.current_stage; return copy; };
    const coded = (code: string, description: string, clock: string, stage?: string) => ({ ...scan(description, clock, stage), provider_code: code });
    const leg = stagedDpdLeg(partner(coded('OTHER', 'Sample update', '2026-01-17T09:00:00+01:00'),
      coded('SPL', 'Your parcel is on its way', '2026-01-17T00:53:00+01:00'), coded('ORI', 'Your parcel arrived at our depot', '2026-01-12T15:50:00Z'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T15:50:00Z')));
    expect(leg.events!.map(event => event.stage)).toEqual([undefined, 'in_transit', 'accepted', 'accepted']);
    // After DPD's own transit or customs scan, an origin depot's intake is no longer the acceptance.
    const imported = stagedDpdLeg(partner(coded('ORI', 'Your parcel arrived at our depot', '2026-01-14T08:00:00Z'),
      coded('CUSTOMS', 'Sample customs', '2026-01-13T08:00:00Z', 'customs')));
    expect(imported.events!.map(event => event.stage)).toEqual(['in_transit', 'customs']);
    // DPD words SPL as moving the parcel on before its origin depot too.
    const early = stagedDpdLeg(partner(coded('ORI', 'Your parcel arrived at our depot', '2026-01-12T15:50:00Z'),
      coded('SPL', 'Your parcel is on its way', '2026-01-12T09:00:00Z')));
    expect(early.events!.map(event => event.stage)).toEqual(['accepted', undefined]);
    expect(stagedDpdLeg({ status: 'in_transit', events: [] })).toEqual({ status: 'in_transit', events: [] });
    // Back at the delivery center after a missed delivery, the parcel waits for the next round.
    const missed = stagedDpdLeg(partner(coded('AT_DELIVERY_CENTER', 'At delivery center', '2026-01-17T16:52:00+01:00'),
      coded('UNSUCCESSFUL_DELIVERY_ATTEMPT', 'Unsuccessful delivery attempt', '2026-01-17T12:59:00+01:00', 'failed_attempt'),
      coded('AT_DELIVERY_CENTER', 'At delivery center', '2026-01-17T07:43:00+01:00'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T15:50:00Z')));
    expect(missed.events!.map(event => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', undefined], ['in_transit', undefined], ['accepted', undefined]]);
    // The same hand-over again days later, after BRT has the shipping data, moves the parcel on: it does not take the
    // stage back to the acceptance.
    const repeated = unstagedSummary(partner(coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-15T01:44:00+01:00'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T10:23:00+01:00')));
    expect(stagedDpdLeg(repeated)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Parcel handed to DPD' });
    expect(stagedDpdLeg(repeated).events!.map(event => event.stage)).toEqual(['in_transit', 'accepted']);
    const sent = withOriginLeg(brt([preAdvice('2026-01-12T13:59:00+01:00')], 'pending'), stagedDpdLeg(repeated));
    expect(sent).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Parcel handed to DPD' });
    // A copy of one scan at the same minute is not a second hand-over.
    const copied = stagedDpdLeg(partner(coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T10:23:00+01:00'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T10:23:00+01:00')));
    expect(copied.events!.map(event => event.stage)).toEqual(['accepted', 'accepted']);
    // Nor is the same hand-over again within hours.
    const twice = stagedDpdLeg(partner(coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T10:31:00+01:00'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T10:23:00+01:00')));
    expect(twice.events!.map(event => event.stage)).toEqual(['accepted', 'accepted']);
  });

  it('gives the DPD leg the stage of the summary scan it staged, when DPD gave the parcel none', () => {
    const coded = (code: string, description: string, clock: string, stage?: string) => ({ ...scan(description, clock, stage), provider_code: code });
    const unstagedLeg = (result: CarrierResult) => { const copy = { ...result }; delete copy.current_stage; return copy; };
    const unstaged = unstagedLeg(partner(coded('IN_TRANSIT', 'Your parcel is on its way', '2026-01-17T00:53:00+01:00'),
      coded('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T15:50:00Z', 'accepted')));
    expect(stagedDpdLeg(unstaged)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Your parcel is on its way' });
    // So does BRT's answer while it has only the shipping data.
    const result = withOriginLeg(brt([preAdvice('2026-01-12T10:10:00')], 'pending'), stagedDpdLeg(unstaged));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Your parcel is on its way' });
    // A stage DPD gave the parcel stands, and a summary left unstaged gives none.
    expect(stagedDpdLeg({ ...unstaged, current_stage: 'accepted' }).current_stage).toBe('accepted');
    const early = unstagedLeg(partner(coded('SPL', 'Your parcel is on its way', '2026-01-12T09:00:00Z')));
    expect(stagedDpdLeg(early).current_stage).toBeUndefined();
  });

  it("gives BRT's own scans the stage its status map gives their label", () => {
    const events = parseBrt(html, NUMBER).events!;
    expect(events.some((event) => event.stage === 'delivered')).toBe(true);
    for (const event of events) {
      expect(event.provider_code).toBeUndefined();
      expect(statusMap.stage(null, normalizeStatusWording(event.description ?? '')), event.description).toBe(event.stage);
    }
  });

  it('keeps only partner scans surely before a wall clock, and leaves a shipment without a dated leg as it was', () => {
    const local = brt([scan('COLLECTED', '2026-01-13T18:00:00', 'accepted'), preAdvice('2026-01-12T10:00:00')]);
    const result = withOriginLeg(local, partner(scan('Sample late', '2026-01-13T04:30:00Z'), scan('Sample early', '2026-01-13T03:30:00Z')));
    expect(descriptions(result)).toEqual(['COLLECTED', 'Sample early', 'SHIPPING INFO SENT TO BRT']);
    expect(withOriginLeg(local, partner(scan('Sample late', '2026-01-13T04:30:00Z')))).toBe(local);
    expect(withOriginLeg(local, partner(scan('Sample undated', '2026-01-10T08:00:00')))).toBe(local);
    expect(withOriginLeg(local, { status: 'in_transit', events: [] })).toBe(local);
  });

  it('keeps the partner\'s delivery estimate until BRT delivers the parcel or scans it on a later day', () => {
    const estimated = (expected_delivery: string, expected_delivery_from?: string) => ({
      ...partner(scan('Sample handed over', '2026-01-12T15:50:00Z')), expected_delivery, ...(expected_delivery_from ? { expected_delivery_from } : {}) });
    const moving = brt([scan('DEPARTED', '2026-01-13T21:00:00+01:00', 'in_transit'), preAdvice('2026-01-12T18:02:00+01:00')]);
    expect(withOriginLeg(moving, estimated('2026-01-14'))).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-14' });
    expect(withOriginLeg(moving, estimated('2026-01-14T13:00:00+01:00', '2026-01-14T09:00:00+01:00')))
      .toMatchObject({ expected_delivery_from: '2026-01-14T09:00:00+01:00', expected_delivery: '2026-01-14T13:00:00+01:00' });
    expect(withOriginLeg(moving, estimated('2026-01-13')).expected_delivery).toBe('2026-01-13');
    // A day BRT's scans have passed, or a parcel BRT delivered or holds for collection, has no estimate.
    expect(withOriginLeg(moving, estimated('2026-01-12'))).not.toHaveProperty('expected_delivery');
    for (const stage of ['delivered', 'ready_for_pickup']) {
      const done = brt([scan('Sample', '2026-01-13T21:00:00+01:00', stage), preAdvice('2026-01-12T18:02:00+01:00')]);
      expect(withOriginLeg(done, estimated('2026-01-14')), stage).not.toHaveProperty('expected_delivery');
    }
    // A partner's answer that stands for BRT's keeps its estimate.
    const italian = { ...partner({ ...scan('Sample transit', '2026-01-13T15:58:00+01:00'), location: 'Sample Town, IT' }),
      expected_delivery: '2026-01-15', expected_delivery_from: '2026-01-14' };
    expect(partnerShipment(italian)).toMatchObject({ expected_delivery_from: '2026-01-14', expected_delivery: '2026-01-15' });
  });

  it("puts DPD's newer milestones first for a parcel BRT sent abroad, under the DPD number its detail gives", async () => {
    const DPD_NUMBER = `99${'0'.repeat(11)}8`;
    // No arrival depot in Italy, the parcel's DPD number, and BRT's newest scan its own departure from the depot of origin.
    const sent = (place = 'TEST DEPOT (990)') => edit($ => {
      $('.table_dati_spedizione tr').last().remove();
      $('.table_dati_spedizione').append(`<tr><td class="bold">Parcel number dpd</td><td>${DPD_NUMBER}</td></tr>`);
      $('.table_stato_dati tr').slice(1).each((_, row) => { $(row).children('td').eq(2).text('TEST DEPOT (990)'); });
      const first = $('.table_stato_dati tr').eq(1).children('td');
      first.eq(2).text(place); first.eq(3).text('DEPARTED');
    });
    const answer = stagedDpdLeg({ status: 'in_transit', history_truncated: true, events: [
      { description: 'Your parcel is on its way', provider_code: 'IN_TRANSIT', time: '2026-01-17T03:03:00+01:00' },
      { description: 'Parcel handed to DPD', provider_code: 'PARCEL_HANDED', time: '2026-01-16T20:49:00+01:00' }] });
    const dpd = vi.fn<BrtOriginLookup>(async () => answer);
    const tracker = (body: string) => new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body)),
      origins: { dpd, chronopost: vi.fn<BrtOriginLookup>() } });
    const result = await tracker(sent()).fetch(NUMBER, { budgetMs: 10_000 });
    expect(dpd).toHaveBeenCalledTimes(1);
    expect(dpd.mock.calls[0]![0]).toBe(DPD_NUMBER);
    expect(dpd.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Your parcel is on its way',
      last_update: '2026-01-17T03:03:00+01:00' });
    // DPD's hand-over came before BRT's departure.
    expect(descriptions(result).slice(0, 2)).toEqual(['Your parcel is on its way', 'DEPARTED']);
    expect(result.events!.filter((event) => event.provider_code)).toHaveLength(1);
    // Once BRT copies a scan of the network that delivers the parcel, that network is followed instead.
    expect(await tracker(sent('DPD DE SAMPLE (991)')).fetch(NUMBER)).toEqual(parseBrt(sent('DPD DE SAMPLE (991)'), NUMBER));
    // An outage of DPD's leaves BRT's answer.
    dpd.mockRejectedValueOnce(new IndeterminateError('DPD', 'Sample outage'));
    expect(await tracker(sent()).fetch(NUMBER)).toEqual(parseBrt(sent(), NUMBER));
    expect(dpd).toHaveBeenCalledTimes(2);
  });

  it("reads DPD's onward milestones after BRT's newest scan, and stages a hand-over then as transit", () => {
    const departed = brt([scan('DEPARTED', '2026-01-16T21:00:00+01:00', 'in_transit'), scan('COLLECTED', '2026-01-16T12:00:00+01:00', 'accepted')]);
    const older = partner(scan('Parcel handed to DPD', '2026-01-16T20:49:00+01:00', 'accepted'));
    expect(withOnwardLeg(departed, older)).toBe(departed);
    // A newest scan on a wall clock alone cannot be ordered with DPD's.
    const local = brt([scan('DEPARTED', '2026-01-16T21:00:00', 'in_transit')]);
    expect(withOnwardLeg(local, partner(scan('Your parcel is on its way', '2026-01-17T03:03:00+01:00', 'in_transit')))).toBe(local);
    const handed = withOnwardLeg(departed, partner(scan('Parcel handed to DPD', '2026-01-16T22:10:00+01:00', 'accepted')));
    expect(handed).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Parcel handed to DPD', last_update: '2026-01-16T22:10:00+01:00' });
    expect(handed.events![0]).toMatchObject({ stage: 'in_transit' });
    const delivered = withOnwardLeg(departed, partner(scan('Delivered', '2026-01-19T11:00:00+01:00', 'delivered')));
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-19T11:00:00+01:00' });
    // A milestone without a stage gives the newest scan, not a stage.
    expect(withOnwardLeg(departed, partner(scan('Sample notice', '2026-01-17T09:00:00+01:00'))))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Sample notice', last_update: '2026-01-17T09:00:00+01:00' });
  });

  it('asks the partner named by the oldest depot about the same BRTcode within the lookup budget', async () => {
    const page = (location: string) => edit($ => $('.table_stato_dati tr').last().children('td').eq(2).text(location));
    const dpd = vi.fn<BrtOriginLookup>(async () => partner(scan('Sample handed over', '2026-01-10T08:00:00Z')));
    const chronopost = vi.fn<BrtOriginLookup>();
    const tracker = (body: string) => new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body)), origins: { dpd, chronopost } });
    const result = await tracker(page('DPD SAMPLE (990)')).fetch(NUMBER, { budgetMs: 10_000 });
    expect(dpd).toHaveBeenCalledTimes(1);
    expect(dpd.mock.calls[0]![0]).toBe(NUMBER);
    expect(dpd.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    expect(dpd.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    expect(chronopost).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-01-16T21:07:00+01:00' });
    expect(result.events!.map(event => event.description).slice(-3)).toEqual(['COLLECTED', 'Sample handed over', 'SHIPPING INFO SENT TO BRT']);
    // A shipment that started at one of BRT's depots, or a parcel the partner cannot answer for, keeps BRT's answer.
    expect(await tracker(html).fetch(NUMBER)).toEqual(parseBrt(html, NUMBER));
    expect(dpd).toHaveBeenCalledTimes(1);
    dpd.mockRejectedValueOnce(new IndeterminateError('DPD', 'Sample outage'));
    expect(await tracker(page('DPD SAMPLE (990)')).fetch(NUMBER)).toEqual(parseBrt(page('DPD SAMPLE (990)'), NUMBER));
    // The caller's cancellation still ends the lookup.
    const controller = new AbortController();
    dpd.mockImplementationOnce(async () => { controller.abort(); throw new Error('aborted'); });
    await expect(tracker(page('DPD SAMPLE (990)')).fetch(NUMBER, { signal: controller.signal })).rejects.toBeInstanceOf(Error);
  });

  it('takes a partner\'s answer for a BRTcode BRT has not processed only when it shows the parcel bound for Italy', () => {
    const placed = (location: string) => partnerShipment(partner({ ...scan('Sample transit', '2026-01-13T15:58:00+01:00'), location },
      scan('Sample preparation', '2026-01-12T07:45:00+01:00')));
    for (const location of ['Sample Town - IT (depot 82)', 'Sample Town - IT', 'Sample Town, IT', 'Italy']) {
      expect(placed(location), location).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Sample transit',
        destination_country: 'IT', events: [expect.objectContaining({ location }), expect.anything()] });
    }
    const bound = partnerShipment({ ...partner(scan('Sample preparation', '2026-01-12T07:45:00+01:00')), destination_country: 'IT',
      delivery_carrier: 'dpd-de', delivery_tracking_number: OTHER });
    expect(bound).toMatchObject({ destination_country: 'IT', last_update: '2026-01-12T07:45:00+01:00' });
    expect(bound).not.toHaveProperty('delivery_carrier');
    expect(bound).not.toHaveProperty('delivery_tracking_number');
    expect(bound).not.toHaveProperty('history_truncated');
    // A scan elsewhere, a place without a country, another destination or no scan proves nothing.
    for (const location of ['Sample Town - FR (depot 82)', 'Sample Town, DE', 'SAMPLE ITALIA HUB', 'Sample IT Town', '']) expect(placed(location), location).toBeNull();
    expect(partnerShipment({ ...partner(scan('Sample transit', '2026-01-13T15:58:00+01:00')), destination_country: 'FR' })).toBeNull();
    expect(partnerShipment({ status: 'in_transit', destination_country: 'IT', events: [] })).toBeNull();
  });

  it('asks Chronopost, then DPD, about a BRTcode BRT has not processed, and keeps BRT\'s answer when neither shows Italy', async () => {
    const italian = partner({ ...scan('Sample transit', '2026-01-13T15:58:00+01:00'), location: 'Sample Town - IT (depot 82)' });
    const elsewhere = partner({ ...scan('Sample transit', '2026-01-13T15:58:00+01:00'), location: 'Sample Town - FR' });
    const chronopost = vi.fn<BrtOriginLookup>(async () => italian);
    const dpd = vi.fn<BrtOriginLookup>(async () => elsewhere);
    const tracker = (origins = { chronopost, dpd }) => new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(notFoundPage)), origins });
    expect(await tracker().fetch(NUMBER, { budgetMs: 10_000 })).toEqual(partnerShipment(italian));
    expect(chronopost.mock.calls[0]![0]).toBe(NUMBER);
    expect(chronopost.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    expect(dpd).not.toHaveBeenCalled();
    chronopost.mockRejectedValueOnce(new IndeterminateError('Chronopost', 'Sample outage'));
    dpd.mockResolvedValueOnce(partner({ ...scan('Sample transit', '2026-01-13T15:58:00+01:00'), location: 'Sample Town, IT' }));
    expect(await tracker().fetch(NUMBER)).toMatchObject({ destination_country: 'IT', events: [expect.objectContaining({ location: 'Sample Town, IT' })] });
    chronopost.mockResolvedValueOnce(elsewhere);
    await expect(tracker().fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found', provider: 'BRT' });
    expect(dpd).toHaveBeenCalledTimes(2);
    // Shipment numbers, a tracker without partners and BRT's other answers ask no one.
    chronopost.mockClear();
    await expect(tracker().fetch(SHIPMENT)).rejects.toMatchObject({ reason: 'portal_not_found' });
    await expect(new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(notFoundPage)) }).fetch(NUMBER))
      .rejects.toMatchObject({ reason: 'portal_not_found' });
    await expect(new BrtTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(negative())), origins: { chronopost, dpd } }).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(chronopost).not.toHaveBeenCalled();
    // The caller's cancellation still ends the lookup.
    const controller = new AbortController();
    chronopost.mockImplementationOnce(async () => { controller.abort(); throw new Error('aborted'); });
    await expect(tracker().fetch(NUMBER, { signal: controller.signal })).rejects.not.toMatchObject({ reason: 'portal_not_found' });
  });

  it('recognizes a code BRT labelled again from BRT\'s page for the BRTcode the DPD group files it under', async () => {
    const originalCodeParcel = vi.spyOn(DPDTracker.prototype, 'originalCodeParcel');
    try {
      const fetcher = vi.fn<typeof fetch>(async (url) => response(String(url).includes(`brtCode=${OTHER}`) ? html.replaceAll(NUMBER, OTHER) : negative()));
      originalCodeParcel.mockResolvedValue(OTHER);
      expect(await adapter(environment(fetcher)).recognize!(NUMBER)).toMatchObject({ known: true });
      expect(originalCodeParcel).toHaveBeenCalledTimes(1);
      expect(originalCodeParcel.mock.calls[0]![0]).toBe(NUMBER);
      // A code the group files under no other BRTcode keeps BRT's negative.
      originalCodeParcel.mockResolvedValue(null);
      expect(await adapter(environment(fetcher)).recognize!(NUMBER)).toEqual({ known: false });
    } finally {
      originalCodeParcel.mockRestore();
    }
  });

  it('wires Chronopost to its own endpoint for tracking, and recognizes from BRT alone', async () => {
    const body = edit($ => $('.table_stato_dati tr').last().children('td').eq(2).text('CHR-FR SAMPLE (998)'));
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).startsWith('https://vas.brt.it/') ? response(body) : new Response('', { status: 404 }));
    const instance = adapter(environment(fetcher));
    expect(await instance.recognize!(NUMBER)).toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await instance.track({ number: NUMBER, postcode: null })).toEqual(parseBrt(body, NUMBER));
    expect(fetcher).toHaveBeenCalledTimes(3);
    const [url, init] = fetcher.mock.calls[2]!;
    expect(String(url)).toBe('https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS');
    expect(String(init?.body)).toContain(`<skybillNumber>${NUMBER}</skybillNumber>`);
  });
});

describe('BRT through the DPD group while its tracker is down', () => {
  const MAINTENANCE = () => new Response(null, { status: 302, headers: { Location: 'manutenzione_new.htm' } });
  const reply = () => JSON.parse(readFileSync(new URL('./fixtures/group-out-for-delivery.json', import.meta.url), 'utf8')) as
    Record<string, unknown> & { status: Record<string, unknown>; parcelHistory: Record<string, unknown>[] };
  const milestone = (code: string, description: string, time: string, stage?: string): CarrierEvent =>
    ({ time, location: '', description, provider_code: code, ...(stage ? { stage } : {}) });
  const answer = (...events: CarrierEvent[]): CarrierResult => ({ status: 'in_transit', last_status_text: events[0]!.description,
    last_update: events[0]!.time ?? null, history_truncated: true, events });

  it('stages each milestone as in DPD\'s leg, and names BRT as the one the parcel was handed to', () => {
    const handed = milestone('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T18:38:11+01:00');
    const result = groupShipment(answer(milestone('PARCEL_OUT_FOR_DELIVERY', 'Parcel out for delivery', '2026-01-14T08:50:13+01:00', 'out_for_delivery'),
      milestone('AT_DELIVERY_CENTER', 'At delivery center', '2026-01-14T07:43:09+01:00'),
      milestone('IN_TRANSIT', 'Your parcel is on its way', '2026-01-12T22:56:06+01:00'), handed));
    expect(result.events!.map(event => [event.description, event.stage])).toEqual([['Parcel out for delivery', 'out_for_delivery'],
      ['At delivery center', 'in_transit'], ['Your parcel is on its way', 'in_transit'], ['Parcel handed to BRT', 'accepted']]);
    expect(result).toMatchObject({ last_status_text: 'Parcel out for delivery', history_truncated: true });
    expect(groupShipment(answer(handed))).toMatchObject({ last_status_text: 'Parcel handed to BRT', events: [{ description: 'Parcel handed to BRT', stage: 'accepted' }] });
  });

  it('asks the group about a BRTcode only while BRT\'s tracker is down, and keeps the outage when the group cannot answer', async () => {
    const group = vi.fn<BrtOriginLookup>(async () => answer(milestone('IN_TRANSIT', 'Your parcel is on its way', '2026-01-12T22:56:06+01:00'),
      milestone('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T18:38:11+01:00')));
    const tracker = (reply = MAINTENANCE) => new BrtTracker({ fetcher: vi.fn<typeof fetch>(async () => reply()), group });
    const result = await tracker().fetch(NUMBER, { budgetMs: 10_000 });
    expect(group).toHaveBeenCalledTimes(1);
    expect(group.mock.calls[0]![0]).toBe(NUMBER);
    expect(group.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    expect(result.events!.map(event => [event.description, event.stage])).toEqual([['Your parcel is on its way', 'in_transit'], ['Parcel handed to BRT', 'accepted']]);
    group.mockRejectedValueOnce(new IndeterminateError('BRT', 'DPD returned no Italian country evidence'));
    await expect(tracker().fetch(NUMBER)).rejects.toBeInstanceOf(MaintenanceError);
    // Shipment numbers, BRT's own answers and its other failures ask no one.
    group.mockClear();
    await expect(tracker().fetch(SHIPMENT)).rejects.toBeInstanceOf(MaintenanceError);
    expect(await tracker(() => response()).fetch(NUMBER)).toEqual(parseBrt(html, NUMBER));
    await expect(tracker(() => new Response('', { status: 404 })).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(group).not.toHaveBeenCalled();
  });

  it('asks the group while BRT\'s gateway answers for a server that is down, and keeps that failure when the group cannot answer', async () => {
    const group = vi.fn<BrtOriginLookup>(async () => answer(milestone('IN_TRANSIT', 'Your parcel is on its way', '2026-01-12T22:56:06+01:00'),
      milestone('PARCEL_HANDED', 'Parcel handed to DPD', '2026-01-12T18:38:11+01:00')));
    const gateway = (status: number) => new BrtTracker({ group,
      fetcher: vi.fn<typeof fetch>(async () => new Response('<html><body><center><h1>502 Bad Gateway</h1></center></body></html>',
        { status, headers: { 'Content-Type': 'text/html' } })) });
    for (const status of [502, 503, 504]) {
      expect((await gateway(status).fetch(NUMBER, { budgetMs: 10_000 })).events!.map(event => event.description))
        .toEqual(['Your parcel is on its way', 'Parcel handed to BRT']);
    }
    expect(group).toHaveBeenCalledTimes(3);
    group.mockRejectedValueOnce(new IndeterminateError('BRT', 'DPD returned no Italian country evidence'));
    await expect(gateway(502).fetch(NUMBER)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 502 });
    // A server error that is not the gateway's, and a shipment number, ask no one.
    group.mockClear();
    await expect(gateway(500).fetch(NUMBER)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 500 });
    await expect(gateway(502).fetch(SHIPMENT)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 502 });
    expect(group).not.toHaveBeenCalled();
  });

  it('asks the group while BRT cannot be reached, after giving BRT\'s page part of the budget', async () => {
    const group = vi.fn<BrtOriginLookup>(async () => answer(milestone('IN_TRANSIT', 'Your parcel is on its way', '2026-01-12T22:56:06+01:00')));
    const unreachable = () => new BrtTracker({ group, fetcher: vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed'); }) });
    expect((await unreachable().fetch(NUMBER, { budgetMs: 15_000 })).events!.map(event => event.description)).toEqual(['Your parcel is on its way']);
    expect(group.mock.calls[0]![1].budgetMs).toBeGreaterThan(14_000);
    // BRT's page gets eight seconds of a fifteen-second lookup, and the failure stands when the group cannot answer.
    group.mockRejectedValueOnce(new IndeterminateError('BRT', 'DPD returned no Italian country evidence'));
    await expect(unreachable().fetch(NUMBER, { budgetMs: 15_000 })).rejects.toMatchObject({ name: 'UpstreamNetworkError', request: { timeout_ms: 8_000 } });
    // A shipment number keeps the whole budget for BRT and asks no one.
    group.mockClear();
    const shipment = await unreachable().fetch(SHIPMENT, { budgetMs: 15_000 }).catch((error: unknown) => error);
    expect(shipment).toMatchObject({ name: 'UpstreamNetworkError', request: { timeout_ms: expect.any(Number) } });
    expect((shipment as UpstreamNetworkError).request!.timeout_ms).toBeGreaterThan(14_000);
    expect(group).not.toHaveBeenCalled();
  });

  it("gives the day BRT's page expects the delivery on until its scans overtake it, with a partner's hours on that day", () => {
    const box = (label: string, day: string) => `<!-- <table class="table_dati_spedizione"><tr><td>Consegna prevista</td><td>13.01.2026</td></tr></table> -->
      <table class="table_dati_spedizione"><tbody><tr><td class="bold" style="color: blue"> ${label} </td><td> ${day} </td></tr></tbody></table>`;
    // On its way since 13 January, and then as the fixture ends, delivered.
    const onTheWay = (label: string, day: string) => edit($ => { $('.table_stato_dati tr').slice(1, 5).remove(); $('body').append(box(label, day)); });
    for (const [label, day] of [['Consegna stimata', 'il 15.01.2026'], ['Expected delivery date', '15.01.2026']] as const) {
      expect(parseBrt(onTheWay(label, day), NUMBER), label).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-15' });
    }
    for (const day of ['12.01.2026', '31.02.2026', 'domani', '']) {
      expect(parseBrt(onTheWay('Consegna stimata', day), NUMBER), day).not.toHaveProperty('expected_delivery');
    }
    expect(parseBrt(edit($ => $('body').append(box('Consegna stimata', 'il 16.01.2026'))), NUMBER)).not.toHaveProperty('expected_delivery');
    // The day the delivery was asked for stands in without its hour, but never a day it was asked for before or after.
    for (const day of ['on 15.01.2026 09.00', 'on 15.01.2026', 'il 15.01.2026']) {
      expect(parseBrt(onTheWay('Consegna richiesta', day), NUMBER), day).toHaveProperty('expected_delivery', '2026-01-15');
    }
    for (const day of ['15.01.2026', 'dal 15.01.2026', 'before 15.01.2026', 'on 12.01.2026']) {
      expect(parseBrt(onTheWay('Consegna richiesta', day), NUMBER), day).not.toHaveProperty('expected_delivery');
    }
    expect(parseBrt(onTheWay('Consegna stimata', 'il 15.01.2026').replace('</body>', `${box('Consegna richiesta', 'on 16.01.2026')}</body>`), NUMBER))
      .toHaveProperty('expected_delivery', '2026-01-15');
    const own = parseBrt(onTheWay('Consegna stimata', 'il 15.01.2026'), NUMBER);
    // A delivery missed on the day leaves the next one open.
    const missed: CarrierResult = { status: 'in_transit', current_stage: 'failed_attempt', events: [{ description: 'Sample', stage: 'failed_attempt', local_time: '2026-01-15T17:12:00' }] };
    expect(withEstimate(missed, { expected_delivery: '2026-01-15' })).toEqual(missed);
    expect(withEstimate(missed, { expected_delivery: '2026-01-16' })).toHaveProperty('expected_delivery', '2026-01-16');
    const hours = { expected_delivery: '2026-01-15T13:00:00+01:00', expected_delivery_from: '2026-01-15T11:00:00+01:00' };
    expect(withEstimate(own, hours)).toEqual({ ...own, ...hours });
    expect(withEstimate(own, { expected_delivery: '2026-01-16' })).toEqual(own);
    // The DPD network's scans abroad can overtake BRT's day.
    const leg = (day: string): CarrierResult => ({ status: 'in_transit', events: [{ description: 'Sample', stage: 'in_transit', time: `${day}T09:00:00+01:00` }] });
    const sent = { ...own, events: [{ description: 'Sample departed', stage: 'in_transit', time: '2026-01-13T21:00:00+01:00' }] };
    expect(withOnwardLeg(sent, leg('2026-01-14'))).toHaveProperty('expected_delivery', '2026-01-15');
    expect(withOnwardLeg(sent, leg('2026-01-16'))).not.toHaveProperty('expected_delivery');
  });

  it('asks the group once for the estimate of a BRTcode on its way, and adds only that', async () => {
    // BRT's own shipment, out for delivery on its day 14.01, without the locker's scans.
    const onTheWay = edit($ => $('.table_stato_dati tr').slice(1, 3).remove());
    const dated = (expected_delivery: string) => ({ ...answer(milestone('IN_TRANSIT', 'Your parcel is on its way', '2026-01-13T22:56:06+01:00')), expected_delivery });
    const group = vi.fn<BrtOriginLookup>(async () => dated('2026-01-14'));
    const tracker = (body: string) => new BrtTracker({ fetcher: vi.fn<typeof fetch>(async () => response(body)), group });
    const own = parseBrt(onTheWay, NUMBER);
    expect(own).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(own).not.toHaveProperty('expected_delivery');
    expect(await tracker(onTheWay).fetch(NUMBER, { budgetMs: 10_000 })).toEqual({ ...own, expected_delivery: '2026-01-14' });
    expect(group).toHaveBeenCalledTimes(1);
    expect(group.mock.calls[0]![0]).toBe(NUMBER);
    expect(group.mock.calls[0]![1].budgetMs).toBeLessThan(10_000);
    // A day BRT's scans have passed, or no answer, leaves BRT's.
    group.mockResolvedValueOnce(dated('2026-01-13'));
    expect(await tracker(onTheWay).fetch(NUMBER)).toEqual(own);
    group.mockRejectedValueOnce(new IndeterminateError('BRT', 'DPD returned no Italian country evidence'));
    expect(await tracker(onTheWay).fetch(NUMBER)).toEqual(own);
    // A delivered parcel, one waiting at a locker, and one the DPD network delivers abroad ask no one.
    group.mockClear();
    const atLocker = edit($ => $('.table_stato_dati tr').slice(1, 2).remove());
    const abroad = edit($ => {
      $('.table_dati_spedizione tr').last().remove();
      $('.table_dati_spedizione').append('<tr><td class="bold">Parcel number dpd</td><td>09980000000001</td></tr>');
      $('.table_stato_dati tr').slice(1, 3).remove();
      $('.table_stato_dati tr').eq(1).children('td').eq(2).text('DPD DE SAMPLE (990)');
    });
    expect(parseBrt(abroad, NUMBER)).toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'dpd-de' });
    for (const body of [html, atLocker, abroad]) await tracker(body).fetch(NUMBER);
    expect(group).not.toHaveBeenCalled();
  });

  it('reads the guest service as BRT\'s unit for a parcel DPD places in Italy, and nowhere else', async () => {
    const routed = (details: () => Response) => besideGuestService(MAINTENANCE, details);
    const fetcher = routed(() => Response.json(reply()));
    const result = await adapter(environment(fetcher)).track({ number: NUMBER, postcode: null });
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: '2026-10-30T08:50:13+01:00',
      expected_delivery: '2026-10-30', history_truncated: true, tracking_url: `https://www.mybrt.it/it/mybrt/my-parcels/search?parcelNumber=${NUMBER}` });
    expect(result.events!.map(event => [event.provider_code, event.stage])).toEqual([['PARCEL_OUT_FOR_DELIVERY', 'out_for_delivery'],
      ['AT_DELIVERY_CENTER', 'in_transit'], ['IN_TRANSIT', 'in_transit'], ['PARCEL_HANDED', 'accepted']]);
    const details = new URL(String(fetcher.mock.calls.at(-1)![0]));
    expect(details.pathname).toBe(`/concept/webservice/v10/parcels/details/${NUMBER}`);
    expect(details.searchParams.get('businessUnit')).toBe('DPD-IT');
    // Placed in another country or in none, the parcel can be another unit's: BRT's outage stands.
    for (const countryCode of ['DE', null]) {
      const elsewhere = routed(() => Response.json({ ...reply(), status: { ...reply().status, countryCode } }));
      await expect(adapter(environment(elsewhere)).track({ number: NUMBER, postcode: null }), String(countryCode)).rejects.toBeInstanceOf(MaintenanceError);
    }
    // Recognition reads BRT alone.
    await expect(adapter(environment(routed(() => Response.json(reply())))).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'maintenance' });
  });
});
