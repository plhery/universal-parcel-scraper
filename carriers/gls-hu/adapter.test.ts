import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { settleRecognition } from '../../core/recognition/index.js';
import { outsideCountryLast } from '../../core/testing/recognition.js';
import { adapter, GLSHungaryTracker, glsHungaryOverviewUrl, glsHungaryParcelDay, normalizeGLSHungaryNumber, parseGLSHungaryOverview } from './adapter.js';
import { glsOnlineUrl, parseGLSOnlinePage, withGLSOnlineScans } from './online.js';
import { statusMap } from './status.js';

// GLS Online's replies for public samples in numbers.json: a parcel delivered in the Czech Republic, and a number the
// Hungarian tracker does not know (GLS Romania's sample).
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DELIVERED = fixture('online-delivered.html');
const UNKNOWN = fixture('online-unknown.html');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });

// Synthetic overview rows in the shape of GLS Hungary's archived public replies (see numbers.json).
const row = (tuNo: string, statusInfo: string, extra: Record<string, unknown> = {}) => ({
  postalCode: '', emailNotificationCard: false, date: '2026-01-02', natSysOwnerCode: 'HU01', owners: [], tuNo,
  progressBar: {
    level: 100, statusInfo, statusText: 'Delivered', retourFlag: false, colourIndex: 4, evtNos: ['3.0'],
    statusBar: [
      { status: 'PREADVICE', imageStatus: 'COMPLETE', imageText: 'Preadvice', statusText: '' },
      { status: statusInfo, imageStatus: 'CURRENT', imageText: 'Delivered', statusText: 'The parcel has been delivered.' },
    ],
  },
  ...extra,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('GLS Hungary input', () => {
  it('takes 10- and 11-digit national numbers and builds the Hungarian overview request', () => {
    expect(normalizeGLSHungaryNumber(' 1000 0000 01 ')).toBe('1000000001');
    expect(normalizeGLSHungaryNumber('01000000001')).toBe('01000000001');
    expect(() => normalizeGLSHungaryNumber('123456789')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => normalizeGLSHungaryNumber('ZZ12345678901')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(glsHungaryOverviewUrl('1000000001', 1)).toBe(
      'https://gls-group.eu/app/service/open/rest/HU/en/rstt029?match=1000000001&type=&caller=witt002&millis=1');
  });
});

describe('GLS Hungary overview', () => {
  it('reads the requested parcel\'s status as a summary in Budapest time', () => {
    expect(parseGLSHungaryOverview({ tuStatus: [row('1000000001', 'DELIVERED')] }, '1000000001')).toMatchObject({
      status: 'delivered', current_stage: 'delivered', canonical_tracking_number: '1000000001',
      summary_only: true, timezone: 'Europe/Budapest', events: [],
    });
    // The page's pointer to the scans below the status goes: the summary has none.
    const pointing = row('1000000001', 'DELIVERED');
    pointing.progressBar.statusBar[1]!.statusText = 'The parcel has been delivered.\nFor more information, please see the detailed shipment tracking below.';
    expect(parseGLSHungaryOverview({ tuStatus: [pointing] }, '1000000001')).toMatchObject({ last_status_text: 'The parcel has been delivered.' });
    expect(parseGLSHungaryOverview({ tuStatus: [row('01000000001', 'PREADVICE')] }, '01000000001')).toMatchObject({
      status: 'pending', current_stage: 'registered', canonical_tracking_number: '01000000001',
    });
  });

  it('binds the row to the whole requested number', () => {
    expect(() => parseGLSHungaryOverview({ tuStatus: [row('1000000002', 'DELIVERED')] }, '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGLSHungaryOverview({ tuStatus: [row('1000000001', 'DELIVERED'), row('1000000001', 'INTRANSIT')] }, '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // An 11-digit row is a different parcel from the 10 digits it ends with.
    expect(() => parseGLSHungaryOverview({ tuStatus: [row('01000000001', 'DELIVERED')] }, '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('leaves an empty list, a row without a status and an unknown code open', () => {
    expect(() => parseGLSHungaryOverview({ tuStatus: [] }, '1000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGLSHungaryOverview({ tuStatus: [{ ...row('1000000001', 'DELIVERED'), progressBar: null }] }, '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGLSHungaryOverview({ tuStatus: [row('1000000001', 'SOMETHINGNEW')] }, '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGLSHungaryOverview({ parcels: [] }, '1000000001')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('GLS Hungary retrieval', () => {
  it('asks the Hungarian path, then GLS Online for the scans', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ tuStatus: [row('90482101783', 'DELIVERED')] })).mockResolvedValueOnce(html(DELIVERED));
    const result = await new GLSHungaryTracker({ fetcher, now: () => 1 }).fetch('90482101783');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe(glsHungaryOverviewUrl('90482101783', 1));
    expect(String(fetcher.mock.calls[1]![0])).toBe('https://online.gls-hungary.com/tt_page.php?tt_value=90482101783');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2025-07-30T14:27:48', timezone: 'Europe/Budapest' });
    expect(result.summary_only).toBeUndefined();
    expect(result.events).toHaveLength(7);
    expect(result.weight_kg).toBe(1.9);
  });

  it("keeps the overview's summary when GLS Online fails or does not know the number", async () => {
    for (const second of [html('<html>busy</html>', 503), html(UNKNOWN), json({ unexpected: true })]) {
      const fetcher = vi.fn().mockResolvedValueOnce(json({ tuStatus: [row('1000000001', 'DELIVERED')] })).mockResolvedValueOnce(second);
      await expect(new GLSHungaryTracker({ fetcher }).fetch('1000000001')).resolves.toMatchObject({ status: 'delivered', summary_only: true, events: [] });
    }
    const hanging = vi.fn().mockResolvedValueOnce(json({ tuStatus: [row('1000000001', 'DELIVERED')] })).mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(new GLSHungaryTracker({ fetcher: hanging }).fetch('1000000001')).resolves.toMatchObject({ summary_only: true });
  });

  it('reads only GLS\'s own not-found codes as a missing parcel', async () => {
    for (const code of ['E000', 'E206']) {
      const fetcher = vi.fn().mockResolvedValue(json({ exceptionText: 'Unfortunately there are no results.', lastError: code }, 404));
      await expect(new GLSHungaryTracker({ fetcher }).fetch('1000000001')).rejects.toMatchObject({ kind: 'not_found' });
    }
    const page = vi.fn().mockResolvedValue(new Response('<html>Not Found</html>', { status: 404 }));
    await expect(new GLSHungaryTracker({ fetcher: page }).fetch('1000000001')).rejects.toMatchObject({ kind: 'indeterminate' });
    const blocked = vi.fn().mockResolvedValue(new Response('<html>blocked</html>', { status: 403 }));
    await expect(new GLSHungaryTracker({ fetcher: blocked }).fetch('1000000001')).rejects.not.toMatchObject({ kind: 'not_found' });
    const page200 = vi.fn().mockResolvedValue(new Response('<html>maintenance</html>', { status: 200 }));
    await expect(new GLSHungaryTracker({ fetcher: page200 }).fetch('1000000001')).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes a parcel from its announcement on, and a number GLS does not know as unknown', async () => {
    const make = (response: Response) => adapter({ fetcher: vi.fn().mockResolvedValue(response), env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    await expect(make(json({ tuStatus: [row('1000000001', 'DELIVERED')] })).recognize!('1000000001'))
      .resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-02T00:00:00', finished: true });
    await expect(make(json({ tuStatus: [row('1000000001', 'PREADVICE')] })).recognize!('1000000001'))
      .resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-02T00:00:00' });
    // An announcement without its day could be another carrier's number under an old label.
    await expect(make(json({ tuStatus: [row('1000000001', 'PREADVICE', { date: '' })] })).recognize!('1000000001')).resolves.toMatchObject({ known: false });
    await expect(make(json({ lastError: 'E000' }, 404)).recognize!('1000000001')).resolves.toEqual({ known: false });
    const unused = vi.fn();
    const instance = adapter({ fetcher: unused, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    await expect(instance.recognize!('ZZ123456789')).resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });

  it('dates its answer by the parcel\'s day, so an older parcel under another carrier\'s number is set aside', async () => {
    const make = (date: unknown) => adapter({ fetcher: vi.fn().mockResolvedValue(json({ tuStatus: [row('3400000001', 'DELIVERED', { date })] })),
      env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    const settle = async (date: unknown) => settleRecognition([{ carrier: 'gls-hu', needsInput: null, preferred: false, status: 'known',
      lastActivityAt: null, ...await make(date).recognize!('3400000001') }], new Date('2026-11-23T12:00:00Z')).carrier;
    await expect(settle('2026-11-02')).resolves.toBe('gls-hu');
    await expect(settle('2026-07-02')).resolves.toBeUndefined();
    const announced = async (date: string) => settleRecognition([{ carrier: 'gls-hu', needsInput: null, preferred: false, status: 'known', lastActivityAt: null,
      ...await adapter({ fetcher: vi.fn().mockResolvedValue(json({ tuStatus: [row('3400000001', 'PREADVICE', { date })] })),
        env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null }).recognize!('3400000001') }], new Date('2026-11-23T12:00:00Z')).carrier;
    await expect(announced('2026-11-22')).resolves.toBe('gls-hu');
    await expect(announced('2026-07-02')).resolves.toBeUndefined();
    // Without a day the answer has no clock, as before.
    await expect(make('soon').recognize!('3400000001')).resolves.toEqual({ known: true, lastActivityAt: null, finished: true });
  });

  it('is asked about its ten digits from Hungary beside the others, and from elsewhere or no country only last', () => {
    for (const number of ['3000000001', '3300000001', '3400000001']) {
      const asked = recognitionAskedCarriers(number, { countryHint: 'HU' });
      expect(asked.indexOf('gls-hu'), number).toBeGreaterThanOrEqual(0);
      expect(asked.indexOf('gls-hu'), number).toBeLessThan(asked.indexOf('packeta'));
      expect(recognitionCandidates(number, { countryHint: 'HU' }).find(({ carrier }) => carrier === 'gls-hu'), number)
        .toEqual(expect.objectContaining({ countryMatch: 'home' }));
      expect(recognitionCandidates(number, { countryHint: 'HU' }).find(({ carrier }) => carrier === 'gls-hu')?.lastResort, number).toBeUndefined();
      for (const options of [{}, { countryHint: 'FR' }, { countryHint: 'DE' }]) {
        expect(recognitionAskedCarriers(number, options), number).not.toContain('gls-hu');
        expect(outsideCountryLast(number, 'gls-hu', options), number).toBe(true);
      }
    }
  });

  it('reads the day of the requested parcel\'s row only', () => {
    expect(glsHungaryParcelDay({ tuStatus: [row('3400000001', 'DELIVERED', { date: '2026-07-02' })] }, '3400000001')).toBe('2026-07-02');
    expect(glsHungaryParcelDay({ tuStatus: [row('3400000002', 'DELIVERED', { date: '2026-07-02' })] }, '3400000001')).toBeNull();
    expect(glsHungaryParcelDay({ tuStatus: [row('3400000001', 'DELIVERED', { date: '2026-13-45' })] }, '3400000001')).toBeNull();
    expect(glsHungaryParcelDay({ lastError: 'E000' }, '3400000001')).toBeNull();
  });
});

describe('GLS Online', () => {
  it('reads every scan with its wall clock, code, wording and depot, newest first', () => {
    const online = parseGLSOnlinePage('GLS Hungary', DELIVERED, '90482101783')!;
    const scans = online.events;
    expect(scans.map((scan) => [scan.local_time, scan.provider_code, scan.stage, scan.location])).toEqual([
      ['2025-07-30T14:27:48', '05', 'delivered', 'Svitavy'],
      ['2025-07-30T07:53:38', '04', 'out_for_delivery', 'Svitavy'],
      ['2025-07-30T07:12:22', '03', 'in_transit', 'Svitavy'],
      ['2025-07-29T19:23:09', '01', 'in_transit', 'Czech Republic'],
      ['2025-07-28T19:09:59', '01', 'in_transit', 'Croatia'],
      ['2025-07-25T21:00:48', '01', 'in_transit', 'Hungary'],
      ['2025-07-25T15:08:57', '51', 'registered', 'Hungary'],
    ]);
    expect(scans[0]).toMatchObject({ description: 'Kiszállítva', stage_source: 'carrier_map' });
    expect(scans[0]!.time).toBeUndefined();
    // The hub's weight; a delivered parcel's window is over, and the sender's MyGLS account beside it is left out.
    expect(online).toEqual({ events: scans, weight_kg: 1.9 });
    expect(JSON.stringify(online)).not.toMatch(/MyGLS|ASFS/);
  });

  it('binds the page to the whole requested number', () => {
    expect(() => parseGLSOnlinePage('GLS Hungary', DELIVERED, '90482101784')).toThrow(expect.objectContaining({ kind: 'schema' }));
    // An 11-digit number is headed by its 10 digits after the leading zero.
    expect(parseGLSOnlinePage('GLS Hungary', DELIVERED.replace('90482101783;', '9048210178;'), '09048210178')!.events).toHaveLength(7);
    expect(() => parseGLSOnlinePage('GLS Hungary', DELIVERED.replace('90482101783;', '9048210178;'), '19048210178'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("reads a sender's locker drop as the acceptance, a locker or ParcelShop for the recipient as ready, and notices as no move", () => {
    // GLS Slovenia's public sample, handed over in a GLS locker and collected from it.
    const locker = parseGLSOnlinePage('GLS Slovenia', fixture('../../gls-si/fixtures/online-locker-pickup.html'), '7014649674')!;
    expect(locker).toMatchObject({ weight_kg: 0.1 });
    expect(locker).not.toHaveProperty('pickup_point');
    expect(locker.events.map((scan) => [scan.provider_code, scan.stage, scan.stage_source]).reverse()).toEqual([
      ['51', 'registered', 'carrier_map'], ['97', 'accepted', 'carrier_map'], ['84', 'accepted', 'none'], ['85', 'accepted', 'none'],
      ['86', 'accepted', 'carrier_map'], ['01', 'in_transit', 'carrier_map'], ['04', 'out_for_delivery', 'carrier_map'], ['05', 'delivered', 'carrier_map'],
    ]);
    // The rows GLS Czech Republic lists for a parcel the driver left at a ParcelShop, and for one GLS put in a locker.
    const page = (...rows: [string, string][]) => `<html><body><table class="cbst-2"><tr><th colspan="4">Parcel Nr.: 1000000001; Client reference: -</th></tr>${
      rows.map(([time, status], index) => `<tr class="colored_${index % 2}"><td>${time}</td><td>${status}</td><td>0 Czech Republic</td><td>-</td></tr>`).join('')
    }</table></body></html>`;
    const shop = parseGLSOnlinePage('GLS Czech Republic', page(
      ['2026-11-06 15:44:56', '05-Doručený'], ['2026-11-06 15:03:12', '55-Doručení do ParcelShopu'], ['2026-11-06 15:03:11', '58-Alternativní doručení'],
      ['2026-11-06 08:15:31', '04-Na doručení'], ['2026-11-05 07:41:51', '51-data received'],
    ), '1000000001')!.events;
    expect(shop.map((scan) => [scan.provider_code, scan.stage])).toEqual([
      ['05', 'delivered'], ['55', 'ready_for_pickup'], ['58', 'out_for_delivery'], ['04', 'out_for_delivery'], ['51', 'registered'],
    ]);
    const box = parseGLSOnlinePage('GLS Czech Republic', page(['2026-11-06 10:00:00', '97-Uloženo do Parcel Boxu'], ['2026-11-06 06:14:48', '03-depo vstup']), '1000000001')!.events;
    expect(box[0]).toMatchObject({ provider_code: '97', stage: 'ready_for_pickup' });
    // A locker's own three-digit problem code, then the ParcelShop the driver chose instead.
    expect(parseGLSOnlinePage('GLS Hungary', page(['2026-11-06 11:00:00', '55-Delivery to ParcelShop'], ['2026-11-06 10:00:00', '401-Parcellocker capacity problem'],
      ['2026-11-06 06:14:48', '04-Delivery list']), '1000000001')!.events.map((scan) => scan.stage)).toEqual(['ready_for_pickup', 'out_for_delivery', 'out_for_delivery']);
    // The sender's cash-on-delivery data, received with its parcel data, moves nothing: its locker drop is the acceptance.
    const cod = parseGLSOnlinePage('GLS Hungary', page(
      ['2026-12-10 10:00:00', '97-Placed in GLS Locker'], ['2026-12-09 14:09:40', '52-Ügyfeles utánvét adat fogadva'],
      ['2026-12-09 14:09:40', '51-Ügyfeles adat fogadva'],
    ), '1000000001')!.events;
    expect(cod.map((scan) => [scan.provider_code, scan.stage, scan.stage_source])).toEqual([
      ['97', 'accepted', 'carrier_map'], ['52', 'registered', 'carrier_map'], ['51', 'registered', 'carrier_map'],
    ]);
  });

  it('reads a wrong address as a failed delivery after a round, and as a hold at the depot without one', () => {
    const stages = (...codes: string[]) => parseGLSOnlinePage('GLS Romania', `<table class="cbst-2"><tr><th colspan="4">Parcel Nr.: 1000000001;</th></tr>${
      codes.map((code, hour) => `<tr><td>2026-11-06 ${String(20 - hour)}:00:00</td><td>${code}-Status</td><td>21 Sampletown</td><td></td></tr>`).join('')}</table>`,
    '1000000001')!.events.map((scan) => scan.stage);
    expect(stages('20', '03', '51')).toEqual(['exception', 'in_transit', 'registered']);
    expect(stages('18', '20', '04', '03')).toEqual(['failed_attempt', 'failed_attempt', 'out_for_delivery', 'in_transit']);
  });

  it("reads the weight, the locker a parcel is left in with its address and place, and the round's window until it is over", () => {
    // The rows GLS Hungary lists for a parcel left in a locker, whose info links it on a map; the depot stands in another town.
    const rows = (...statuses: [string, string, string, string][]) => `<table class="cbst-2"><tr><th colspan="4">Csomagszám: 1000000001;&emsp;Ügyfél hivatkozás: -</th></tr>${
      statuses.map(cells => `<tr><td>${cells.join('</td><td>')}</td></tr>`).join('')}<tr><td colspan=2>Súly:</td><td colspan=2>0.8 Kg</td></tr></table>`;
    const locker = '<a class="tooltip" href="http://maps.google.com/?q=46.19781,18.72368" target="_blank"><b>HU7140-PLOCKER002</b> <span><table>'
      + '<tr><td><b>HU7140-PLOCKER002</b></td></tr><tr><td>Irányítószám:</td><td>7140</td></tr><tr><td>Város:</td><td>BÁTASZÉK</td></tr>'
      + '<tr><td>Utca, hsz.:</td><td>Budai út 116</td></tr><tr><td>Kapcsolattartó:</td><td></td></tr><tr><td>Vasárnap</td><td>00:00-24:00</td></tr></table></span></a>';
    const round: [string, string, string, string][] = [['2026-11-10 07:29:51', '04-Kézbesítésre átvéve', '71 SZEKSZÁRD', '10:00-13:00'],
      ['2026-11-09 23:59:59', '01-Irányítás és súly rögzítése, beérkezés', '0 Hungary', '61']];
    const left: [string, string, string, string] = ['2026-11-10 11:05:19', '54-CsomagAutomatában elhelyezve', '71 SZEKSZÁRD', locker];
    const read = (heading: string, page: string) => withGLSOnlineScans(parseGLSHungaryOverview({ tuStatus: [row('1000000001', heading)] }, '1000000001'),
      parseGLSOnlinePage('GLS Hungary', page, '1000000001'));
    expect(read('INDELIVERY', rows(...round))).toMatchObject({ current_stage: 'out_for_delivery', weight_kg: 0.8,
      expected_delivery_from: '2026-11-10T10:00:00+01:00', expected_delivery: '2026-11-10T13:00:00+01:00' });
    // Abroad the window is on the recipient's clock.
    expect(read('INDELIVERY', rows(round[0]!, ['2026-11-10 01:00:00', '01-Beérkezés', '0 Romania', ''], round[1]!)).expected_delivery)
      .toBe('2026-11-10T13:00:00+02:00');
    const point = 'HU7140-PLOCKER002\nBudai út 116\n7140 BÁTASZÉK';
    const waiting = read('INDELIVERY', rows(left, ...round));
    expect(waiting).toMatchObject({ weight_kg: 0.8, pickup_point: point });
    expect(waiting.events![0]).toMatchObject({ location: 'BÁTASZÉK', point: { latitude: 46.19781, longitude: 18.72368 }, stage: 'ready_for_pickup' });
    expect(waiting.expected_delivery ?? null).toBeNull();
    const collected = read('DELIVERED', rows(['2026-11-10 12:42:03', '05-Kiszállítva', '0 Hungary', '-'], left, ...round));
    expect(collected).toMatchObject({ status: 'delivered', pickup_point: point });
    expect(collected.expected_delivery ?? null).toBeNull();
    // One the driver took back out of the locker was brought to the door, and one sent back waits nowhere.
    for (const after of ['04-Kézbesítésre átvéve', '23-Vissza a feladónak']) {
      expect(read('INDELIVERY', rows(['2026-11-11 07:42:03', after, '71 SZEKSZÁRD', '-'], left, ...round)), after).not.toHaveProperty('pickup_point');
    }
    // A window that is none, or a weight the hub has yet to take, says nothing.
    const bare = read('INDELIVERY', rows(['2026-11-10 07:29:51', '04-Kézbesítésre átvéve', '71 SZEKSZÁRD', '-']).replace('0.8 Kg', ' Kg'));
    expect(bare.expected_delivery ?? null).toBeNull();
    expect(bare).not.toHaveProperty('weight_kg');
  });

  it('reads when the point is open from its rows of a weekday, in any order, while the parcel waits there alone', () => {
    const readAt = new Date('2026-11-10T12:00:00Z');
    const read = (days: [string, string][], newer: [string, string][] = [], name = 'CZ60000-SAMPLESHOP') => {
      const shop = `<a class="tooltip" href="http://maps.google.com/?q=49.10000,16.50000" target="_blank"><b>${name}</b> <span><table>`
        + `<tr><td><b>${name}</b></td></tr><tr><td>PSČ:</td><td>60000</td></tr><tr><td>Město:</td><td>Vzorov</td></tr>`
        + '<tr><td>Adresa:</td><td>Ukázková 1</td></tr><tr><td>Kontaktní osoba:</td><td></td></tr><tr><td><b>Otevírací doba:</b></td></tr>'
        + `${days.map(([day, hours]) => `<tr><td>${day}</td><td>${hours}</td></tr>`).join('')}</table></span></a>`;
      const page = `<table class="cbst-2"><tr><th colspan="4">Číslo balíku: 1000000001; -</th></tr>${
        newer.map(([time, status]) => `<tr><td>${time}</td><td>${status}</td><td>60 Vzorov</td><td>-</td></tr>`).join('')
      }<tr><td>2026-11-10 11:05:19</td><td>55-Doručení do ParcelShopu</td><td>60 Vzorov</td><td>${shop}</td></tr>`
        + '<tr><td>2026-11-10 07:29:51</td><td>04-Na doručení</td><td>60 Vzorov</td><td>-</td></tr></table>';
      const result = normalizeCarrierResult(withGLSOnlineScans(parseGLSHungaryOverview({ tuStatus: [row('1000000001', newer.length ? 'DELIVERED' : 'DELIVEREDPS')] }, '1000000001'),
        parseGLSOnlinePage('GLS Czech Republic', page, '1000000001'), readAt));
      expect(result).toMatchObject({ pickup_point: `${name}\nUkázková 1\n60000 Vzorov` });
      expect(result.events?.length).toBe(2 + newer.length);
      return result.pickup_hours;
    };
    const week: [string, string][] = [['Středa', '08:30-17:00'], ['Pátek', '08:30-12:00, 13:00-17:00'], ['Úterý', '08:30-12:00 13:00-17:00'],
      ['Čtvrtek', '00:00-24:00'], ['Pondělí', '8:30 - 17:00'], ['Sobota', '08:30-12:00'], ['Neděle', '']];
    expect(read(week)).toEqual({ time_zone: 'Europe/Prague', read_at: '2026-11-10T12:00:00Z', week: [[['08:30', '17:00']], [['08:30', '12:00'], ['13:00', '17:00']],
      [['08:30', '17:00']], [['00:00', '24:00']], [['08:30', '12:00'], ['13:00', '17:00']], [['08:30', '12:00']], null] });
    // Every language the networks' pages are in.
    for (const days of ['Hétfő Kedd Szerda Csütörtök Péntek Szombat Vasárnap', 'Pondelok Utorok Streda Štvrtok Piatok Sobota Nedeľa',
      'Monday Tuesday Wednesday Thursday Friday Saturday Sunday', 'Luni Marți Miercuri Joi Vineri Sâmbătă Duminică', 'LUNI Marţi Miercuri Joi Vineri Sambata Duminica']) {
      expect(read(days.split(' ').map((day, index) => [day, `0${index}:30-24:00`] as [string, string]).reverse())?.week, days)
        .toEqual([0, 1, 2, 3, 4, 5, 6].map((index) => [[`0${index}:30`, '24:00']]));
    }
    // On the clock of the point's own country, wherever the newest hub is; without one, of the network's.
    expect(read(week, [], 'RO400001-MINTA')?.time_zone).toBe('Europe/Bucharest');
    expect(read(week, [], 'Minta bolt')?.time_zone).toBe('Europe/Budapest');
    // A day whose hours can't be read, or told twice, is not told; the others stay.
    expect(read([['Pondělí', 'zavřeno'], ['Úterý', '08:30'], ['Středa', '17:00-08:30'], ['Čtvrtek', '08:30-12:00-17:00'], ['Pátek', '08:30-17:00'], ['Pátek', '09:00-17:00'],
      ['Sobota', '09:00-12:00']])?.week).toEqual([null, null, null, null, null, [['09:00', '12:00']], null]);
    expect(read([])).toBeUndefined();
    expect(read([['Neděle', '']])).toBeUndefined();
    expect(read(week, [['2026-11-10 15:44:56', '05-Doručený']])).toBeUndefined();
  });

  it("reads the search form as a number it does not know, and another page as no answer", () => {
    expect(parseGLSOnlinePage('GLS Hungary', UNKNOWN, '6238006415')).toBeNull();
    expect(() => parseGLSOnlinePage('GLS Hungary', '<html><body>Service unavailable</body></html>', '1000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('builds the page address and stages codes, not wording', () => {
    expect(glsOnlineUrl('online.gls-czech.com', '05044347584')).toBe('https://online.gls-czech.com/tt_page.php?tt_value=05044347584');
    expect(statusMap.stage('05', 'Doručený')).toBe('delivered');
    expect(statusMap.stage('04', 'Rollkarte-pozícia')).toBe('out_for_delivery');
    expect(statusMap.stage('55', 'Delivery to ParcelShop')).toBe('ready_for_pickup');
    expect(statusMap.stage('54', 'CsomagAutomatában elhelyezve')).toBe('ready_for_pickup');
    // A locker drop's stage depends on whether GLS had moved the parcel, and a notice keeps the stage before it.
    expect(statusMap.stage('97', 'Placed in GLS Locker')).toBeUndefined();
    expect(statusMap.gapNote?.('97', 'Placed in GLS Locker')).toMatch(/locker/);
    expect(statusMap.stage(null, 'Delivered')).toBeUndefined();
    // The codes of GLS's published list no scan has shown: a round's reasons, a parcel sent back or kept from delivery,
    // customs, and notices.
    for (const [code, stage] of [['12', 'failed_attempt'], ['23', 'exception'], ['43', 'exception'], ['56', 'ready_for_pickup'], ['60', 'customs'],
      ['65', 'in_transit'], ['80', 'in_transit'], ['83', 'registered'], ['92', 'delivered']] as const) expect(statusMap.stage(code, ''), code).toBe(stage);
    for (const code of ['84', '85', '87', '58', '91', '99', '401']) {
      expect(statusMap.stage(code, ''), code).toBeUndefined();
      expect(statusMap.gaps.find((gap) => gap.code === code)?.note, code).toMatch(/keeps the stage/);
    }
  });
});
