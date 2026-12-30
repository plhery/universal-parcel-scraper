import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/index.js';
import { adapter, FIC_TRACKER, FicTracker } from './adapter.js';
import { normalizeFicNumber, parseFic } from './parser.js';
import { ficStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'ZZZ0000GB99999999980';
const TRANSIT = 'ZZZ0000US00000000025';
const UNKNOWN = 'ZZZ0000GB00000000033';

const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const schema = expect.objectContaining({ kind: 'schema' });

describe('FedEx International Connect HTTP adapter', () => {
  it('asks the tracker for the whole number in capitals through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new FicTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zzz0000gb 99999999980 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(url).toBe(`${FIC_TRACKER}?MyFICNumber=${DELIVERED}`);
    expect(init).toMatchObject({ signal: expect.any(AbortSignal), headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fedex-international-connect', step: 'direct', outcome: 'ok' }));
  });

  it('reads the wall clocks, the partner the tracker’s button opens, and none of the shipper’s reference or local number', () => {
    const result = parseFic(page('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'DELIVERED', last_update: null, last_update_local: '2026-03-03T13:05:00', service_name: 'FIC - Tracked',
      weight_kg: 1.25, destination_country: 'GB', delivery_carrier: 'royal-mail', delivery_tracking_number: 'OJ000000014GB' });
    expect(result).not.toHaveProperty('delivered_at');
    // The depot scan listed twice is one scan.
    expect(result.events!.map((event) => [event.local_time, event.provider_code ?? null, event.stage, event.location ?? null])).toEqual([
      ['2026-03-03T13:05:00', null, 'delivered', null],
      ['2026-03-03T07:40:00', '340', 'out_for_delivery', null],
      ['2026-03-02T21:15:00', '210', 'in_transit', null],
      ['2026-02-27T18:02:11', '222', 'in_transit', 'BASILDON, GB'],
      ['2026-02-27T09:31:45', '217', 'in_transit', 'BASILDON, GB'],
      ['2026-02-26T23:10:02', '198', 'accepted', 'BASILDON, GB'],
      ['2026-02-26T16:00:00', '218', 'accepted', null],
      ['2026-02-25T10:12:30', '218', 'registered', null],
    ]);
    expect(result.events!.every((event) => !('time' in event))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/REF-PRIVATE|LOCAL0000000PRIVATE|Total Pieces/);
  });

  it('dates the scans on the zone of their place or leg', () => {
    const dated = dateLocalClocks('fedex-international-connect', parseFic(page('in-transit'), TRANSIT));
    expect(dated.events!.map((event) => [event.time_zone, event.time_zone_basis])).toEqual([
      ['Asia/Seoul', 'place'],
      ['America/New_York', 'place'],
      ['America/New_York', 'place'],
      ['America/New_York', 'place'],
      ['America/New_York', 'neighbour'],
      ['America/New_York', 'neighbour'],
    ]);
  });

  it('reads the partner\'s scans without a place on the destination\'s clock, and FIC\'s own on their place\'s', () => {
    const handover = "<tr  valign=top>\n\t<td>27th Feb 2026 12:20:00</td>\n\t<td><span class='description'>RECEIVED BY PARTNER CARRIER</span></td>\n"
      + '\t<td>212</td>\n\t<td></td>\n</tr>\n';
    const value = (destination: string) => page('delivered').replaceAll('<td nowrap>UNITED KINGDOM</td>', `<td nowrap>${destination}</td>`)
      .replace('<tr  valign=top>\n\t<td>27th Feb 2026 09:31:45</td>', `${handover}<tr  valign=top>\n\t<td>27th Feb 2026 09:31:45</td>`);
    const result = parseFic(value('HUNGARY'), DELIVERED);
    expect(result.last_update).toBe('2026-03-03T13:05:00+01:00');
    expect(dateLocalClocks('fedex-international-connect', result).events!.map((event) => [event.time, event.time_zone_basis])).toEqual([
      ['2026-03-03T13:05:00+01:00', 'destination'],
      ['2026-03-03T07:40:00+01:00', 'destination'],
      ['2026-03-02T21:15:00+01:00', 'destination'],
      ['2026-02-27T18:02:11+00:00', 'place'],
      ['2026-02-27T12:20:00+01:00', 'destination'],
      ['2026-02-27T09:31:45+00:00', 'place'],
      ['2026-02-26T23:10:02+00:00', 'place'],
      ['2026-02-26T16:00:00+00:00', 'neighbour'],
      ['2026-02-25T10:12:30+00:00', 'neighbour'],
    ]);
    // A destination on several clocks leaves them to the scans around them.
    expect(parseFic(value('UNITED STATES'), DELIVERED).events!.every((event) => !('time' in event))).toBe(true);
  });

  it('reads Spring\'s rows on Dutch time until the parcel lands, and what follows on the destination\'s', () => {
    const row = (clock: string, description: string, code: string) => `<tr  valign=top>\n\t<td>${clock}</td>\n`
      + `\t<td><span class='description'>${description}</span></td>\n\t<td>${code}</td>\n\t<td></td>\n</tr>\n`;
    const partnerPage = (link: string) => page('delivered').replaceAll('<td nowrap>UNITED KINGDOM</td>', '<td nowrap>CHILE</td>')
      .replaceAll(String.raw`https:\/\/www.royalmail.com\/track-your-item#\/tracking-results\/OJ000000014GB`, link)
      .replace("<tr class='delivered' valign=top>", `${row('5th Mar 2026 04:30:00', 'RECEIVED INTO CUSTOMS', '432')}${row('4th Mar 2026 15:50:00', 'ARRIVED IN COUNTRY / NON EU PRESENTED TO CUSTOMS', '204')}${
        row('28th Feb 2026 13:50:00', 'IN TRANSIT', '106')}${row('28th Feb 2026 11:00:00', 'RECEIVED BY PARTNER CARRIER', '212')}<tr class='delivered' valign=top>`);
    const spring = parseFic(partnerPage(String.raw`https:\/\/mailingtechnology.com\/tracking\/?tn=OJ000000014GB`), DELIVERED);
    expect(spring.delivery_carrier).toBe('spring-gds');
    const rows = (result: ReturnType<typeof parseFic>) => dateLocalClocks('fedex-international-connect', result).events!.slice(0, 4)
      .map((event) => [event.time, event.time_zone_basis]);
    expect(rows(spring)).toEqual([
      ['2026-03-05T04:30:00-03:00', 'destination'],
      ['2026-03-04T15:50:00-03:00', 'destination'],
      ['2026-02-28T13:50:00+01:00', 'carrier'],
      ['2026-02-28T11:00:00+01:00', 'carrier'],
    ]);
    // Another partner's rows keep the clock of the scans around them.
    expect(rows(parseFic(partnerPage(String.raw`https:\/\/example.com\/OJ000000014GB`), DELIVERED))[2]).toEqual(['2026-02-28T13:50:00+00:00', 'neighbour']);
    // Without a row for the arrival in the country, its depot and round are there all the same.
    const finland = parseFic(page('delivered').replaceAll('<td nowrap>UNITED KINGDOM</td>', '<td nowrap>FINLAND</td>')
      .replaceAll(String.raw`https:\/\/www.royalmail.com\/track-your-item#\/tracking-results\/OJ000000014GB`, String.raw`https:\/\/mailingtechnology.com\/tracking\/?tn=OJ000000014GB`)
      .replace("<tr class='delivered' valign=top>", `${row('5th Mar 2026 09:30:00', 'OUT FOR DELIVERY', '340')}${row('5th Mar 2026 07:30:00', 'ARRIVED AT DELIVERY DEPOT', '201')}${
        row('28th Feb 2026 13:50:00', 'IN TRANSIT', '106')}${row('28th Feb 2026 11:00:00', 'RECEIVED BY PARTNER CARRIER', '212')}<tr class='delivered' valign=top>`), DELIVERED);
    expect(rows(finland)).toEqual([
      ['2026-03-05T09:30:00+02:00', 'destination'],
      ['2026-03-05T07:30:00+02:00', 'destination'],
      ['2026-02-28T13:50:00+01:00', 'carrier'],
      ['2026-02-28T11:00:00+01:00', 'carrier'],
    ]);
  });

  it('reads the rows after the customs clearance of a parcel sent to its destination country on that country\'s clock', () => {
    const result = {
      status: 'delivered' as const,
      destination_country: 'AU',
      events: [
        { local_time: '2026-12-21T14:03:00', description: 'DELIVERED', stage: 'delivered' as const },
        { local_time: '2026-12-21T00:21:00', description: 'OUT FOR DELIVERY', stage: 'out_for_delivery' as const },
        { local_time: '2026-12-18T16:47:00', description: 'CUSTOMS CLEARED', stage: 'in_transit' as const },
        { local_time: '2026-12-15T07:17:00', description: 'DEPARTED INTERNATIONAL FREIGHT DEPOT', stage: 'in_transit' as const },
        { local_time: '2026-12-14T13:05:00', description: 'DEPARTED TO DESTINATION COUNTRY', stage: 'in_transit' as const },
        { local_time: '2026-12-11T17:17:52', description: 'ACCEPTED AT FEDEX INTERNATIONAL CONNECT CENTRE', location: 'SADDLE BROOK, 07663, US', stage: 'accepted' as const },
      ],
    };
    // On New York's clock the delivery would come five hours after the read.
    expect(dateLocalClocks('fedex-international-connect', result, Date.parse('2026-12-21T18:40:00Z')).events!
      .map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-21T14:03:00+11:00', 'Australia/Sydney', 'destination'],
      ['2026-12-21T00:21:00+11:00', 'Australia/Sydney', 'destination'],
      ['2026-12-18T16:47:00+11:00', 'Australia/Sydney', 'destination'],
      ['2026-12-15T07:17:00-05:00', 'America/New_York', 'neighbour'],
      ['2026-12-14T13:05:00-05:00', 'America/New_York', 'neighbour'],
      ['2026-12-11T17:17:52-05:00', 'America/New_York', 'place'],
    ]);
  });

  it('reads the rows of Canada Post\'s customs facility and of the airport before it in UTC, and the shared dating leaves them so', () => {
    const row = (clock: string, description: string, code: string, location = 'CANADA POST CORPORATION FACILITY, TORONTO-A') => `<tr  valign=top>\n\t<td>${clock}</td>\n`
      + `\t<td><span class='description'>${description}</span></td>\n\t<td>${code}</td>\n\t<td>${location}</td>\n</tr>\n`;
    const value = page('in-transit').replace('<tr  valign=top>\n\t<td>20th Mar 2026 21:11:00</td>',
      `${row('21st Mar 2026 01:37:00', 'RECEIVED INTO CUSTOMS', '432')}${row('21st Mar 2026 01:35:00', 'ARRIVED IN COUNTRY / NON EU PRESENTED TO CUSTOMS', '204')}${
        row('20th Mar 2026 22:34:00', 'ARRIVAL AT DESTINATION HUB', '247', 'MONTREAL / PIERRE ELLIOTT TRUDEAU INTERNATIONAL AIRPORT, MONTREAL')}`
      + '<tr  valign=top>\n\t<td>20th Mar 2026 21:11:00</td>');
    const result = parseFic(value, TRANSIT);
    expect(result).toMatchObject({ last_update: '2026-03-21T01:37:00Z' });
    expect(result).not.toHaveProperty('last_update_local');
    const dated = dateLocalClocks('fedex-international-connect', result, Date.parse('2026-03-21T04:10:00Z'));
    expect(dated.events!.slice(0, 4).map((event) => [event.time, event.time_zone, event.time_zone_basis, event.local_time])).toEqual([
      ['2026-03-21T01:37:00Z', 'UTC', 'carrier', undefined],
      ['2026-03-21T01:35:00Z', 'UTC', 'carrier', undefined],
      ['2026-03-20T22:34:00Z', 'UTC', 'carrier', undefined],
      ['2026-03-20T21:11:00+09:00', 'Asia/Seoul', 'place', '2026-03-20T21:11:00'],
    ]);
  });

  it('names Canada Post by its details link for another post\'s number, which its tracker follows too', () => {
    const value = page('delivered').replaceAll('OJ000000014GB', 'EH000000014JE')
      .replaceAll('https:\\/\\/www.royalmail.com\\/track-your-item#\\/tracking-results\\/', 'https:\\/\\/www.canadapost.ca\\/trackweb\\/en#\\/details\\/');
    expect(value).toContain('canadapost.ca\\/trackweb\\/en#\\/details\\/EH000000014JE');
    expect(parseFic(value, DELIVERED)).toMatchObject({ delivery_carrier: 'canada-post', delivery_tracking_number: 'EH000000014JE' });
  });

  it('reads the shipper that the label and the collection name, and none from the general words', () => {
    expect(parseFic(page('delivered'), DELIVERED).sender_name).toBe('Example Shop');
    expect(parseFic(page('delivered').replaceAll('EXPECTED FROM Example Shop', 'LABEL CREATED'), DELIVERED).sender_name).toBe('Example Shop');
    expect(parseFic(page('delivered').replaceAll('Example Shop', 'CLIENT'), DELIVERED)).not.toHaveProperty('sender_name');
    expect(parseFic(page('in-transit'), TRANSIT)).not.toHaveProperty('sender_name');
  });

  it('names no partner for a button to another site or another number', () => {
    const result = parseFic(page('in-transit'), TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', destination_country: 'KR', weight_kg: 0.4 });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    // The post's own number is still the parcel's international number.
    expect(result.international_tracking_number).toBe('LB000000014SE');
    expect(parseFic(page('in-transit').replaceAll('LB000000014SE', 'LB000000015SE'), TRANSIT)).not.toHaveProperty('international_tracking_number');
    const delivered = page('delivered');
    for (const changed of [
      delivered.replaceAll('tracking-results\\/OJ000000014GB', 'tracking-results\\/OJ000000028GB'),
      delivered.replaceAll('https:\\/\\/www.royalmail.com\\/track-your-item#\\/tracking-results\\/', 'https:\\/\\/www.example.com\\/track?id='),
      delivered.replaceAll("window.open('https:", "window.open('not a link:"),
      delivered.replaceAll('<th nowrap>Tracking Number:</th><td nowrap>OJ000000014GB</td>', '<th nowrap>Tracking Number:</th><td nowrap></td>'),
    ]) {
      const other = parseFic(changed, DELIVERED);
      expect(other).toMatchObject({ status: 'delivered' });
      expect(other).not.toHaveProperty('delivery_carrier');
    }
  });

  it('reads the no-record page as not found, and any other page as a schema failure', async () => {
    expect(() => parseFic(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const delivered = page('delivered');
    const second = delivered.slice(delivered.indexOf("<div class='BodyBlock'>"), delivered.indexOf("<div id='Footer'>"));
    for (const value of [
      page('not-found').replace(UNKNOWN, DELIVERED).replace('Sorry we have no record', 'Please try again'),
      page('not-found'),
      delivered.replace(`<td nowrap>${DELIVERED}</td>\n\t<th nowrap>Shippers Ref`, '<td nowrap>ZZZ0000GB00000000041</td>\n\t<th nowrap>Shippers Ref'),
      delivered.replace("</div>\n<div id='Footer'>", `${second}</div>\n<div id='Footer'>`),
      delivered.replace('3rd Mar 2026 13:05:00', '31st Feb 2026 13:05:00'),
      delivered.replace('<td>340</td>', '<td>OUT</td>'),
      delivered.replace("<td><span class='description'>SITE SCAN</span></td>", ''),
      '<html><body>Service unavailable</body></html>',
    ]) expect(() => parseFic(value, DELIVERED)).toThrow(schema);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(page('not-found')));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads a parcel with an empty history as one with no scans yet', () => {
    const delivered = page('delivered');
    const empty = delivered.replace(/<tr [^>]*valign=top>\n\t<td>[\s\S]*?<\/tr>\n/g, '');
    expect(() => parseFic(empty, DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('leaves wording it has not recorded without a stage', () => {
    const value = page('delivered').replace('>DELIVERED<', '>DELIVERY EXCEPTION<').replace('>LABEL CREATED<', '>LABEL VOIDED<');
    const result = parseFic(value, DELIVERED);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'DELIVERY EXCEPTION' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(ficStage('218', 'LABEL VOIDED')).toBeNull();
    expect(ficStage('222', 'DEPARTED Example Shop')).toBeNull();
    expect(ficStage(null, 'OUT FOR DELIVERY')).toBeNull();
  });

  it("reads the partner carrier's routing to the destination as transit", () => {
    expect(ficStage('299', 'ROUTED TO DESTINATION')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it("reads the partner carrier's round that did not deliver as a failed attempt", () => {
    expect(ficStage('285', 'DELIVERY ATTEMPTED')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(ficStage(null, 'DELIVERY ATTEMPTED')).toBeNull();
  });

  it('reads the arrival in the country as customs, and as transit inside the European Union', () => {
    const arrival = (origin: string, destination: string, hub: string) => {
      const number = `ZZZ0000${origin}00000000025`;
      const value = page('in-transit').replaceAll(TRANSIT, number).replaceAll('SOUTH KOREA', destination).replace(/NEWARK|SADDLE BROOK, US/g, hub);
      return parseFic(value, number);
    };
    expect(arrival('NL', 'GERMANY', 'VENLO, NL')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(arrival('NL', 'GERMANY', 'VENLO, NL').events![0]).toMatchObject({ provider_code: '204', stage: 'in_transit', stage_source: 'carrier_map' });
    // From or to a country outside the Union, or by the British hub, the goods come before customs.
    for (const [origin, destination, hub] of [['US', 'GERMANY', 'NEWARK'], ['NL', 'UNITED KINGDOM', 'VENLO, NL'], ['NL', 'GERMANY', 'BASILDON, GB']] as const) {
      expect(arrival(origin, destination, hub).events![0], `${origin} ${destination} ${hub}`).toMatchObject({ provider_code: '204', stage: 'customs' });
    }
  });

  it('reads the parcel the tracker finds by its partner post’s number, only when that is the parcel’s tracking number', async () => {
    const PARTNER = 'OJ000000014GB';
    const value = page('delivered').replace(`Shipment Details &nbsp;# ${DELIVERED}`, `Shipment Details &nbsp;# ${PARTNER}`);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(value));
    await expect(carrier(fetcher).track({ number: ' oj 000000014 gb ' })).resolves.toMatchObject({ status: 'delivered',
      current_stage: 'delivered', delivery_carrier: 'royal-mail', delivery_tracking_number: PARTNER });
    expect(fetcher.mock.calls[0]![0]).toBe(`${FIC_TRACKER}?MyFICNumber=${PARTNER}`);
    for (const other of [
      value.replaceAll(`<td nowrap>${PARTNER}</td>`, '<td nowrap>OJ000000028GB</td>'),
      value.replaceAll(`<td nowrap>${DELIVERED}</td>`, '<td nowrap>REF-PRIVATE-2</td>'),
    ]) expect(() => parseFic(other, PARTNER)).toThrow(schema);
    // The page for an FIC number stays bound to the FIC number.
    expect(() => parseFic(page('delivered'), PARTNER)).toThrow(schema);
    expect(() => parseFic(value, DELIVERED)).toThrow(schema);
    // Recognition asks only about FIC's own numbers.
    const unasked = vi.fn<typeof fetch>();
    await expect(carrier(unasked).recognize!(PARTNER)).resolves.toEqual({ known: false });
    expect(unasked).not.toHaveBeenCalled();
  });

  it('refuses numbers outside the layouts of FIC and its partner posts without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZZZ0000GB0000000001', 'ZZ00000GB00000000017', 'OJ00000014GB', 'REF-PRIVATE-1', `ZZZ${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeFicNumber('zzz-0000-gb-99999999980')).toBe(DELIVERED);
  });

  it('recognizes a number the tracker knows, and not one it does not', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html(page('delivered')))).recognize!(DELIVERED))
      .resolves.toMatchObject({ known: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html(page('not-found')))).recognize!(UNKNOWN))
      .resolves.toEqual({ known: false });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('12345')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    // Starlinks Global prints the same shape; FIC, with many more shippers, is asked first.
    expect(recognitionCandidates(DELIVERED).map((candidate) => candidate.carrier)).toEqual(['fedex-international-connect', 'starlinks-global']);
  });

  it('sends a read that fails to connect once more inside the budget', async () => {
    fakeBudgetClock();
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(html(page('in-transit')));
    await expect(carrier(flaky).track({ number: TRANSIT })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('answers through the facade with deduced zones when the partner does not answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(FIC_TRACKER)
      ? html(page('delivered')) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'fedex-international-connect' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'fedex-international-connect', source: 'fedex-international-connect', result: { current_stage: 'delivered' } });
    expect(answer.result.events.find((event) => event.location === 'BASILDON, GB')).toMatchObject({ time_zone: 'Europe/London', time_zone_basis: 'place' });
  });
});

describe('FedEx International Connect status vocabulary', () => {
  it('maps every scan it recorded to the stage recorded for it', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry && entry.code ? entry.code : null;
      const wording = entry.wording.replace('<shipper>', 'Example Shop');
      expect(statusMap.stage(code, wording), wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'fedex-international-connect', providerCode: code, description: wording }), wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'fedex-international-connect', providerCode: '999', description: 'Sample Status' })).toEqual({ kind: 'unknown' });
  });
});
