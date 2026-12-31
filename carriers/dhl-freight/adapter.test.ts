import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, DHL_FREIGHT_SEARCH, DhlFreightTracker } from './adapter.js';
import { dhlFreightQuery, parseDhlFreight } from './parser.js';
import { dhlFreightStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'SMP-DL-0000001';
const IN_TRANSIT = 'JND00000000000000031';
const UNKNOWN = 'SMP-DL-0000009';
// A synthetic SSCC whose last digit is its GS1 check.
const SSCC = '340000000000000014';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (html: string, number: string) => parseDhlFreight(html, dhlFreightQuery(number));
const reply = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The delivered page with its history rows replaced. */
const withRows = (rows: string) => fixture('delivered')
  .replace(/(<table[^>]*id="sendungsHistorieOne">[\s\S]*?Status date<\/th>\s*<\/tr>)[\s\S]*?(<\/table>)/, `$1${rows}$2`);
const row = (status: string, terminal: string, date: string) =>
  `<tr><td>&nbsp;</td><td valign="top">${status}</td><td valign="top"><a href="#">${terminal}</a></td><td valign="top">${date}</td></tr>`;
// F5's answer to a request its firewall turns away.
const REJECTED = '<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.<br><br>Your support ID is: 0000000000000000000</body></html>';

describe('DHL Freight HTTP adapter', () => {
  it('asks ActiveTracing’s English search for the whole number once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new DhlFreightTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' smp dl 0000001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${DHL_FREIGHT_SEARCH}?autoSearch=true&search=consignmentId&l=EN&a=${DELIVERED}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('body');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'dhl-freight', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('types a package ID in the package field and an SSCC with its 00', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('in-transit')));
    await carrier(fetcher).track({ number: IN_TRANSIT.toLowerCase() });
    await expect(carrier(fetcher).track({ number: SSCC })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).search)).toEqual([
      `?search=consignmentId&at=package&valuePackageField=${IN_TRANSIT}&focus=search3&searchConsignmentId=track&l=EN`,
      `?search=consignmentId&at=package&valuePackageField=00${SSCC}&focus=search3&searchConsignmentId=track&l=EN`,
    ]);
    expect(dhlFreightQuery('900000002')).toEqual({ number: '900000002', field: 'consignment', value: '900000002' });
    // A Swedish domestic consignment, such as a parcel for a DHL Service Point, has ten digits.
    expect(dhlFreightQuery('9900000017')).toEqual({ number: '9900000017', field: 'consignment', value: '9900000017' });
    expect(dhlFreightQuery('SMPDL0000002')).toEqual({ number: 'SMPDL0000002', field: 'consignment', value: 'SMP-DL-0000002' });
  });

  it('keeps each terminal’s wall clock, or only its day, newest first', () => {
    const result = parse(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-04T14:55:00', expected_delivery: null,
      service_name: 'DHL Road Freight Standard', weight_kg: 1250, destination_country: 'AT', receiver_address: 'ZIELDORF' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location ?? null, event.stage ?? null])).toEqual([
      // The delivery rows name no terminal.
      ['2026-03-04T14:55:00', 'Delivered', null, 'delivered'],
      ['2026-03-04T08:30:00', 'Out for Delivery', null, 'out_for_delivery'],
      ['2026-03-03T06:20:00', 'Received at terminal', 'PROBEDORF, AT', 'in_transit'],
      ['2026-03-02T19:05:00', 'Shipped from terminal', 'MUSTERSTADT, DE', 'in_transit'],
      ['2026-03-02T17:40:00', 'Received at terminal', 'MUSTERSTADT, DE', 'in_transit'],
      ['2026-03-02', 'Collected', 'BEISPIELHEIM, DE', 'accepted'],
      ['2026-03-02T07:15:00', 'Out for Collection', 'MUSTERSTADT, DE', 'registered'],
      ['2026-03-02', 'Consignment created', 'MUSTERSTADT, DE', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    // The consignment IDs and the volume stay out.
    expect(JSON.stringify(result)).not.toMatch(/00012345678|900000001|1\.2|pallet|captcha/i);
  });

  it('keeps only the country where a consignment is booked at the company itself', () => {
    const result = parse(withRows(row('Consignment created', 'SE-DHL FREIGHT (SWEDEN)', '02.03.2026')
      + row('Received at terminal', 'SE-PROVSTAD', '02.03.2026 17:40')), DELIVERED);
    expect(result.events!.map((event) => event.location)).toEqual(['PROVSTAD, SE', 'SE']);
  });

  it('keeps only the country of a terminal that is the country’s own name', () => {
    const place = (terminal: string) => parse(withRows(row('Received at terminal', terminal, '02.03.2026 17:40')), DELIVERED).events![0]!.location;
    expect(['DE-TYSKLAND', 'NL-HOLLAND', 'BE-BELGIUM', 'SE-PROVSTAD'].map(place)).toEqual(['DE', 'NL', 'BE', 'PROVSTAD, SE']);
  });

  it('names the shipment by its order code, with its packages when the page lists as many as it counts', () => {
    expect(parse(fixture('delivered'), '900000001')).toMatchObject({ shipment_number: 'SMPDL0000001',
      piece_numbers: ['JND00000000000000017', 'JND00000000000000024'] });
    expect(parse(fixture('in-transit'), IN_TRANSIT)).toMatchObject({ shipment_number: 'SMPDL0000002', piece_numbers: [IN_TRANSIT] });
    const some = parse(fixture('delivered').replace(/<option value="JND00000000000000024"[\s\S]*?<\/option>/, ''), DELIVERED);
    expect(some.shipment_number).toBe('SMPDL0000001');
    expect(some).not.toHaveProperty('piece_numbers');
  });

  it('reads a consignment between terminals, asked by one of its packages', () => {
    const result = parse(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipped from terminal',
      last_update_local: '2026-03-05T18:10:00', service_name: 'DHL Road Freight Standard', weight_kg: 8 });
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('receiver_address');
    expect(result.events!.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted', 'registered']);
  });

  it('counts a page only when it lists the number asked among the consignment’s IDs, order code or packages', () => {
    for (const number of ['00012345678', '900000001', 'SMPDL0000001', 'smp-dl-0000001', 'JND00000000000000024']) {
      expect(parse(fixture('delivered'), number).current_stage, number).toBe('delivered');
    }
    for (const number of ['900000002', '00012345685', 'SMPDL0000002']) {
      expect(parse(fixture('in-transit'), number).current_stage, number).toBe('in_transit');
    }
    for (const number of ['SMP-DL-0000002', '00012345679', 'JND00000000000000031', SSCC]) {
      expect(() => parse(fixture('delivered'), number), number)
        .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'DHL Freight answered for another consignment' }));
    }
    // An SSCC the page lists without its 00 matches either form.
    const sscc = fixture('in-transit').replace(/JND00000000000000031/g, SSCC);
    expect(parse(sscc, `00${SSCC}`).current_stage).toBe('in_transit');
    expect(parse(sscc, SSCC).current_stage).toBe('in_transit');
  });

  it('keeps a repeated row once and reads a history listed newest first', () => {
    const scans = [row('Collected', 'DE-BEISPIELHEIM', '02.03.2026'), row('Received at terminal', 'DE-MUSTERSTADT', '02.03.2026 17:40'),
      row('Received at terminal', 'DE-MUSTERSTADT', '02.03.2026 17:40'), row('Out for Delivery', '', '03.03.2026 08:30')];
    const oldestFirst = parse(withRows(scans.join('')), DELIVERED);
    expect(oldestFirst.events!.map((event) => event.description)).toEqual(['Out for Delivery', 'Received at terminal', 'Collected']);
    expect(oldestFirst).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    const newestFirst = parse(withRows([...scans].reverse().join('')), DELIVERED);
    expect(newestFirst.events).toEqual(oldestFirst.events);
  });

  it('keeps a row the map does not know, staged by the shared wording rules or not at all', () => {
    const result = parse(withRows(row('Synthetic note', 'DE-MUSTERSTADT', '05.03.2026 10:00')
      + row('Attempted DHL delivery - consignee not met', '', '05.03.2026 11:00')
      + row('Synthetic remark', '', '05.03.2026 12:00')), DELIVERED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Synthetic remark' });
    expect(result.events!.map((event) => event.stage ?? null)).toEqual([null, 'failed_attempt', null]);
    expect(() => parse(withRows(''), DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the receiver notified at a Service Point as ready for pickup, on that product only', () => {
    const scans = withRows(row('Received at terminal', 'SE-PROVSTAD', '18.12.2026 16:06')
      + row('Receiver notified', 'SE-EXEMPELBUTIKEN', '21.12.2026 10:28'));
    const servicePoint = parse(scans.replace('DHL Road Freight Standard', 'DHL Servicepoint Domestic'), DELIVERED);
    expect(servicePoint).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      service_name: 'DHL Servicepoint Domestic', pickup_point: 'EXEMPELBUTIKEN' });
    expect(servicePoint.events!.map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Receiver notified', 'EXEMPELBUTIKEN, SE', 'ready_for_pickup'], ['Received at terminal', 'PROVSTAD, SE', 'in_transit']]);
    // Out to the Service Point is no round to the receiver.
    const out = parse(withRows(row('Your package is out for delivery. You will be notified when it is ready for pickup.', 'SE-PROVSTAD', '21.12.2026 08:00')), DELIVERED);
    expect(out).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // A parcel sent back from there waits there no more.
    const back = withRows(row('Receiver notified', 'SE-EXEMPELBUTIKEN', '21.12.2026 10:28') + row('Received at terminal', 'SE-PROVSTAD', '28.12.2026 16:06'));
    expect(parse(back.replace('DHL Road Freight Standard', 'DHL Servicepoint Domestic'), DELIVERED)).not.toHaveProperty('pickup_point');
    // This one says which, on any product.
    const ready = parse(withRows(row('Out for Delivery', 'NL-VOORBEELDSTAD', '21.12.2026 08:00')
      + row('Shipment ready for receiver pickup - receiver notified', 'NL-VOORBEELDSTAD', '21.12.2026 08:50')), DELIVERED);
    expect(ready).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    // On a freight product the notice can announce the delivery instead.
    const freight = parse(scans, DELIVERED);
    expect(freight).toMatchObject({ current_stage: 'in_transit' });
    expect(freight).not.toHaveProperty('pickup_point');
  });

  it('reads the search page’s notice for the number it repeats as not found', () => {
    expect(() => parse(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const packageSearch = fixture('not-found').replace(`value="${UNKNOWN}" id="quicksearch_01"`, 'value="" id="quicksearch_01"')
      .replace('name="valuePackageField" maxlength="35" size="20" value=""', `name="valuePackageField" maxlength="35" size="20" value="${IN_TRANSIT}"`);
    expect(() => parse(packageSearch, IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The page repeating another number, or no notice at all, is not an answer about this one.
    expect(() => parse(fixture('not-found'), 'SMP-DL-0000008'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'DHL Freight answered for another number' }));
    expect(() => parse(packageSearch, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(fixture('not-found').replace('There is no consignment matching your search criteria.', ''), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'DHL Freight did not complete the search' }));
  });

  it('rejects a changed page', () => {
    for (const html of [
      '<html><head><title>Active Tracing</title></head><body></body></html>',
      '',
      fixture('delivered').replace('id="sendungsHistorieOne"', ''),
      withRows(row('Delivered', '', '31.02.2026 10:00')),
      withRows(row('Delivered', '', '04.03.2026 24:00')),
      withRows(row('Delivered', '', '2026-03-04 10:00')),
      withRows(row('', 'DE-MUSTERSTADT', '04.03.2026 10:00')),
      withRows('<tr><td>&nbsp;</td><td>Delivered</td><td>04.03.2026 10:00</td></tr>'),
      withRows(row('Received at terminal', 'DE-MUSTERSTADT', '04.03.2026 10:00').repeat(301)),
    ]) {
      expect(() => parse(html, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number, a moved route, a refusal, a browser check and a broken page apart', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // The search answers an unknown number with its own page: a 404 or a redirect is a moved route.
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: '/DatPublic/datSelection.do' } })).rejects.toMatchObject({ kind: 'transport' });
    // F5 turns a request away with HTTP 200 as well as 403.
    await expect(lookup(REJECTED)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(REJECTED, { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><head><script src="/TSPD/0000?type=7"></script></head><body></body></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>DHL</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('tries a read that fails to reach ActiveTracing once more', async () => {
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(fixture('delivered')));
    await expect(new DhlFreightTracker({ fetcher, recorder }).fetch(DELIVERED, { budgetMs: 3000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
  });

  it('asks a number no consignment has as the sender’s reference, which recognition does not', async () => {
    const referenced = fixture('delivered').replace(/(<td valign="top" class="lbl">)Product(<\/td>)/, '$1Reference</td><td valign="top">12000000003</td><td valign="top" class="lbl">Product$2');
    const unknown = fixture('not-found').replaceAll(UNKNOWN, '12000000003');
    const answers = (combined: string) => vi.fn<typeof fetch>().mockImplementation(async url => reply(String(url).includes('search=combined') ? combined : unknown));
    const found = answers(referenced);
    await expect(carrier(found).track({ number: '12000000003' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(new URL(String(found.mock.calls[1]![0])).search).toBe('?search=combined&kr=12000000003&focus=search1&searchCombined=track&l=EN');
    // A consignment without that reference, a page that is neither and a second miss leave the not-found.
    for (const body of [fixture('delivered'), '<html></html>', unknown.replace('name="kr" maxlength="70" size="35" value=""', 'name="kr" maxlength="70" size="35" value="12000000003"')]) {
      await expect(carrier(answers(body)).track({ number: '12000000003' })).rejects.toMatchObject({ kind: 'not_found' });
    }
    const recognition = answers(referenced);
    await expect(carrier(recognition).recognize!('12000000003')).resolves.toMatchObject({ known: false });
    expect(recognition).toHaveBeenCalledTimes(1);
    // An order code is DHL's own number, never a reference.
    const code = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found')));
    await expect(carrier(code).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(code).toHaveBeenCalledTimes(1);
  });

  it('reads the ten digits of a Swedish pickup link, whose host names DHL Freight, and nothing else of it', () => {
    for (const link of ['https://hamta.dhl.com/0123456789', 'https://hamta.dhl.com/0123456789/?email=dG9rZW4']) {
      const read = parseTrackingInput(link);
      expect(read).toMatchObject({ trackingNumber: '0123456789', carrier: 'dhl-freight' });
      expect(JSON.stringify(read)).not.toContain('dG9rZW4');
    }
    expect(parseTrackingInput('https://hamta.dhl.com/om/0123456789')).not.toMatchObject({ carrier: 'dhl-freight' });
  });

  it('offers DHL Freight for ten digits at low confidence, asked last and only for a country hint it serves', () => {
    expect(detectCarrierMatch('9900000017')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['dhl-freight']) });
    for (const number of ['990000001', '99000000171', '990000001A']) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('dhl-freight');
    expect(recognitionCandidates('9900000017', { countryHint: 'SE' }).find(({ carrier }) => carrier === 'dhl-freight')).toMatchObject({ lastResort: true });
    expect(recognitionAskedCarriers('9900000017', { countryHint: 'SE' })).not.toContain('dhl-freight');
    expect(recognitionCandidates('9900000017', { countryHint: 'US' }).map(({ carrier }) => carrier)).not.toContain('dhl-freight');
    expect(recognitionCandidates('9900000017').map(({ carrier }) => carrier)).not.toContain('dhl-freight');
  });

  it('offers DHL Freight for eleven digits that open with three zeros, asked last and only for a country hint it serves', () => {
    expect(detectCarrierMatch('00099999999')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: expect.arrayContaining(['dhl-freight']) });
    for (const number of ['00199999999', '99999999999', '000999999999']) expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('dhl-freight');
    expect(recognitionCandidates('00099999999', { countryHint: 'DE' }).find(({ carrier }) => carrier === 'dhl-freight')).toMatchObject({ lastResort: true });
    expect(recognitionAskedCarriers('00099999999', { countryHint: 'DE' })).not.toContain('dhl-freight');
    expect(recognitionCandidates('00099999999', { countryHint: 'US' }).map(({ carrier }) => carrier)).not.toContain('dhl-freight');
    expect(recognitionCandidates('00099999999').map(({ carrier }) => carrier)).not.toContain('dhl-freight');
  });

  it('recognizes a known number and the unknown-number answer, and asks nothing for a number DHL Freight does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('delivered')))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    // A local clock dates the last activity without an instant.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-04T14:55:00', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('SMP-0000001')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers DHL Freight does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['SMP-D-0000001', '00012345', 'JND0000000000000003', '340000000000000015', 'SAMPLETRACKING', `00${'0'.repeat(63)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('routes a number filed under DHL Freight to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'dhl-freight' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'dhl-freight', source: 'dhl-freight', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(`${DHL_FREIGHT_SEARCH}?`))).toBe(true);
  });
});

describe('DHL Freight status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string }[]) {
      expect(statusMap.stage('', entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(dhlFreightStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'dhl-freight', providerCode: null, description: 'Out for Collection' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // A hold until the next delivery day of an area not served daily: the goods wait at the terminal.
    expect(statusMapAnswer({ carrier: 'dhl-freight', providerCode: null,
      description: 'Shipment on hold - Non daily delivery. - To be delivered in the next delivery cycle' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'dhl-freight', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // A reason the event table does not list keeps its family's stage.
    expect(dhlFreightStage('Not Collected - synthetic reason')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(dhlFreightStage('Shipment in warehouse – awaiting delivery appointment.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(dhlFreightStage('Synthetic note')).toBeNull();
  });
});
