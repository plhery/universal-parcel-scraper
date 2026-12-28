import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CarrierResult } from '../../core/result/index.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, isValidS10TrackingNumber } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, fetchSunYou, parseSunYouTrackingResponse, SunYouTracker } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';
import { statusMap } from './status.js';

const folder = path.dirname(fileURLToPath(import.meta.url));
const carrier = JSON.parse(
  readFileSync(path.join(folder, 'carrier.json'), 'utf8'),
) as { capabilities: string[] };

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(folder, 'fixtures', name), 'utf8'));
}

const SUNYOU_WRONG_NUMBER = 'SY00000000000';

/** The endpoint answers JSONP, not JSON. */
function jsonpResponse(payload: unknown): Response {
  return new Response(`searchCallback(${JSON.stringify(payload)})`);
}

afterEach(() => vi.restoreAllMocks());

describe('SunYou wrong-number handling', () => {
  it('maps the official not-found status to a privacy-safe 404', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonpResponse({
      data: [{
        displayStatus: '0',
        has: true,
        orderNo: SUNYOU_WRONG_NUMBER,
        privateMessage: 'Private upstream details',
      }],
      message: 'success',
      status: 1,
    }));

    try {
      await fetchSunYou(SUNYOU_WRONG_NUMBER);
      throw new Error('Expected the lookup to fail');
    } catch (error) {
      expect(error).toMatchObject({ name: 'NotFoundError', status: 404, kind: 'not_found' });
      expect(String(error)).toContain('SunYou could not locate the shipment');
      expect(String(error)).not.toContain('Private upstream details');
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    const requested = new URL(String(fetcher.mock.calls[0]![0]));
    expect(requested.searchParams.get('trackNumber')).toBe(SUNYOU_WRONG_NUMBER);
  });

  it('keeps an outage or challenge page retryable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      '<html><title>Service unavailable</title></html>',
    ));

    await expect(fetchSunYou(SUNYOU_WRONG_NUMBER))
      .rejects.toThrow('SunYou returned an invalid tracking response');
  });

  it('rejects an answer describing a different shipment', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      'searchCallback({"data":[{"orderNo":"SY11111111111","has":false}]})',
    ));

    await expect(fetchSunYou(SUNYOU_WRONG_NUMBER)).rejects.toThrow('different shipment');
  });

  it('uses the environment fetcher the factory hands the tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonpResponse({
      data: [{ orderNo: SUNYOU_WRONG_NUMBER, displayStatus: '1', has: true }],
    }));
    const global = vi.spyOn(globalThis, 'fetch');

    await expect(new SunYouTracker({ fetcher }).fetch(SUNYOU_WRONG_NUMBER))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(global).not.toHaveBeenCalled();
  });
});

describe('SunYou numbers typed with a letter after an S10 number', () => {
  // A made-up S10 number to Chile, whose check digit holds, typed with a letter after it.
  const SERIAL = 'SX000000005CL';
  const notFound = (number: string) => jsonpResponse({ data: [{ orderNo: number, displayStatus: '0', has: false }] });

  it('asks the S10 number when the tracker does not know the number as typed', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(notFound(`${SERIAL}X`))
      .mockResolvedValueOnce(jsonpResponse({ data: [{ orderNo: SERIAL, displayStatus: '1', has: true }] }));
    await expect(new SunYouTracker({ fetcher }).fetch(`${SERIAL}X`)).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('trackNumber'))).toEqual([`${SERIAL}X`, SERIAL]);
  });

  it('keeps the first not-found when the S10 number is unknown too, and asks nothing more for other numbers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(notFound(`${SERIAL}X`)).mockResolvedValueOnce(notFound(SERIAL));
    await expect(new SunYouTracker({ fetcher }).fetch(`${SERIAL}X`)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // A check digit that fails, or no letter after the number, leaves one request.
    for (const number of ['SX000000006CLX', SERIAL, SUNYOU_WRONG_NUMBER]) {
      const once = vi.fn<typeof fetch>().mockResolvedValue(notFound(number));
      await expect(new SunYouTracker({ fetcher: once }).fetch(number)).rejects.toMatchObject({ kind: 'not_found' });
      expect(once, number).toHaveBeenCalledTimes(1);
    }
  });
});

describe('SunYou layouts in detection and recognition', () => {
  // Made-up numbers: UG, nine digits and MV fail the postal check digit; SX, nine digits and CL pass it.
  const OWN = 'UG000000001MV';
  const CHILE = 'SX000000005CL';
  const answer = (has: boolean) => jsonpResponse({ data: [{ orderNo: OWN, displayStatus: has ? '1' : '0', has }] });

  it('suggests SunYou alone for UG, nine digits and MV, and recognition asks it', async () => {
    expect(isValidS10TrackingNumber(OWN)).toBe(false);
    expect(detectCarrierMatch(OWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['sunyou'] });
    expect(recognitionAskedCarriers(OWN)).toEqual(['sunyou']);
    for (const near of ['UG00000001MV', 'UG0000000001MV', 'UA000000001MV', 'UG000000001MX', 'XUG000000001MV']) {
      expect(detectCarrierMatch(near).candidates ?? [], near).not.toContain('sunyou');
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(answer(true)).mockResolvedValueOnce(answer(false));
    const made = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(made.recognize!(OWN)).resolves.toMatchObject({ known: true });
    await expect(made.recognize!(OWN)).resolves.toMatchObject({ known: false });
  });

  it('keeps Correos Chile for its item numbers to Chile and lists SunYou as their origin', () => {
    expect(detectCarrierMatch(CHILE)).toMatchObject({ carrier: 'correos-chile', confidence: 'high', candidates: ['correos-chile'], origins: ['sunyou'] });
    expect(detectCarrierMatch('SX000000005AR').origins).toBeUndefined();
    expect(detectCarrierMatch('RX000000005CL').origins).toBeUndefined();
    // A check digit that fails is no Correos Chile number, and no SunYou one either.
    expect(detectCarrierMatch('SX000000006CL').candidates ?? []).not.toContain('sunyou');
  });
});

describe('official SunYou display statuses', () => {
  it('accepts numeric status codes without treating an array as a code', () => {
    const payload = (displayStatus: unknown) => ({ data: [{ orderNo: SUNYOU_WRONG_NUMBER, has: true, displayStatus }] });
    expect(parseSunYouTrackingResponse(payload(4), SUNYOU_WRONG_NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    for (const value of [['4'], { value: '4' }]) {
      const result = parseSunYouTrackingResponse(payload(value), SUNYOU_WRONG_NUMBER);
      expect(result.status).toBe('in_transit');
      expect(result.current_stage).toBeUndefined();
    }
  });

  it.each([
    ['1', 'in_transit', 'in_transit'],
    ['2', 'out_for_delivery', 'ready_for_pickup'],
    ['3', 'exception', 'failed_attempt'],
    ['4', 'delivered', 'delivered'],
    ['5', 'exception', 'failed_attempt'],
    ['6', 'exception', 'failed_attempt'],
  ] as const)('maps displayStatus %s to %s / %s', async (displayStatus, status, stage) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonpResponse({
      data: [{
        displayStatus,
        has: true,
        orderNo: SUNYOU_WRONG_NUMBER,
        result: {
          origin: {
            items: [{ createTime: '2026-08-30T12:00:00Z', content: 'Latest event' }],
          },
        },
      }],
    }));

    await expect(fetchSunYou(SUNYOU_WRONG_NUMBER)).resolves.toMatchObject({
      status,
      current_stage: stage,
      events: [{ stage }],
    });
  });
});

describe('SunYou event timezones', () => {
  function sunYouResponse(origin: unknown[], destination: unknown[]) {
    return jsonpResponse({
      data: [{
        displayStatus: '4',
        has: true,
        orderNo: SUNYOU_WRONG_NUMBER,
        result: { origin: { items: origin }, destination: { items: destination } },
      }],
    });
  }

  it('honors per-leg offsets and orders by instant rather than wall-clock string', async () => {
    // Observed on a captured SYAE shipment: origin scans carry "+08:00" while
    // the wall-clock strings would sort the other way round.
    // Source: https://github.com/ha-parcel-integrations/ha-sunyou/blob/main/tests/payloads.py
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sunYouResponse(
      [{ createTime: '2021-07-06 01:43:13', timeZone: '+08:00', content: 'Origin scan' }],
      [{ createTime: '2021-07-05 20:00:00', timeZone: '+02:00', content: 'Destination scan' }],
    ));

    const result = await fetchSunYou(SUNYOU_WRONG_NUMBER);
    expect(result.events?.map((event) => [event.description, event.time])).toEqual([
      ['Destination scan', '2021-07-05T20:00:00+02:00'],
      ['Origin scan', '2021-07-06T01:43:13+08:00'],
    ]);
  });

  it('keeps scans of one instant in the carrier\'s order', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sunYouResponse(
      [{ createTime: '2021-07-06 01:43:13', timeZone: '+08:00', content: 'Origin scan' }],
      [{ createTime: '2021-07-08 09:00:00', timeZone: '+02:00', content: 'Arrived' }, { createTime: '2021-07-08 09:00:00', timeZone: '+02:00', content: 'Sorted' }],
    ));

    const result = await fetchSunYou(SUNYOU_WRONG_NUMBER);
    expect(result.events?.map((event) => event.description)).toEqual(['Sorted', 'Arrived', 'Origin scan']);
  });

  it('keeps provider text when no usable offset exists', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sunYouResponse(
      [
        { createTime: '2021-07-06 01:43:13', content: 'No zone' },
        { createTime: '2021-07-06 01:44:13', timeZone: 'Mars', content: 'Bad zone' },
        { createTime: '2021-07-07T01:45:13+08:00', timeZone: '+02:00', content: 'Already offset' },
      ],
      [],
    ));

    const result = await fetchSunYou(SUNYOU_WRONG_NUMBER);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2021-07-07T01:45:13+08:00',
      '2021-07-06 01:44:13',
      '2021-07-06 01:43:13',
    ]);
  });
});

describe('SunYou declared capabilities and privacy', () => {
  const delivered = parseSunYouTrackingResponse(fixture('delivered.json'), 'SYAE100000001');
  const coded = parseSunYouTrackingResponse(fixture('coded.json'), 'SYGB000000001');
  const checks: Record<string, (result: CarrierResult) => boolean> = {
    history: (result) => (result.events?.length ?? 0) > 0,
    location: (result) => (result.events ?? []).some((event) => Boolean(event.location)),
    eta: (result) => Boolean(result.expected_delivery),
    eta_window: (result) => Boolean(result.expected_delivery_from),
    sender_name: (result) => Boolean(result.sender_name),
    pickup_point: (result) => Boolean(result.pickup_point),
    weight: (result) => result.weight_kg != null,
    dimensions: (result) => Boolean(result.dimensions_text),
    delivered_at: (result) => Boolean(result.delivered_at),
    provider_code: (result) => (result.events ?? []).some((event) => Boolean(event.provider_code)),
    delivery_partner: (result) => Boolean(result.delivery_carrier),
    delivery_tracking_number: (result) => Boolean(result.delivery_tracking_number),
  };

  it('merges both legs into one journey ordered by absolute instant', () => {
    expect(delivered).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2026-09-03T11:20:00+02:00',
      expected_delivery: null,
    });
    expect(delivered.events?.map((event) => [event.description, event.time])).toEqual([
      ['Delivered', '2026-09-03T11:20:00+02:00'],
      ['Arrived at the destination facility', '2026-09-02T07:15:00+02:00'],
      ['Departed from the origin facility', '2026-08-29T21:40:00+08:00'],
      ['Shipment picked up', '2026-08-28T09:10:00+08:00'],
    ]);
    // Only the newest scan inherits the shipment-level stage.
    expect(delivered.events?.map((event) => event.stage)).toEqual([
      'delivered', undefined, undefined, undefined,
    ]);
  });

  it("leaves the last-mile number out of the departure's wording; the hand-off carries it", () => {
    expect(coded.events?.find((event) => event.provider_code === 'Dispatch')?.description).toBe('Departed Sunyou Facility');
    expect(coded.delivery_tracking_number).toBe('ZZ000000005GB');
  });

  it.each(carrier.capabilities)('declares %s and a fixture proves it', (capability) => {
    const check = checks[capability];
    expect(check, `unknown capability ${capability}`).toBeTypeOf('function');
    expect(check!(coded)).toBe(true);
  });

  it('reads the recipient’s name and address and drops the signature', () => {
    expect(delivered).toMatchObject({ receiver_name: 'Made Up Recipient', receiver_address: 'Example Street 1\n8000 Example City' });
    expect(coded).not.toHaveProperty('receiver_name');
    const rest = { ...delivered, receiver_name: undefined, receiver_address: undefined };
    const projected = JSON.stringify([rest, coded]);
    for (const value of ['Made Up Recipient', 'Example Street 1', 'proof-of-delivery']) {
      expect(projected).not.toContain(value);
    }
  });
});

describe('SunYou scan codes and last-mile handoff', () => {
  const coded = fixture('coded.json') as { data: [Record<string, unknown>] };
  const withItem = (changes: Record<string, unknown>) => ({ data: [{ ...coded.data[0], ...changes }] });

  it('reads the postcode as the address where the reply has no other, which no viewer of a shared parcel reads', () => {
    const read = (changes: Record<string, unknown>) => parseSunYouTrackingResponse(withItem(changes), 'SYGB000000001');
    const result = read({ postalCode: 'ZZ9 9ZZ' });
    expect(result.receiver_address).toBe('ZZ9 9ZZ');
    expect(viewerText(result)).not.toContain('ZZ9 9ZZ');
    expect(read({ postalCode: 'ZZ9 9ZZ', receiverAddress: 'Example Street 1, ZZ9 9ZZ Example City' }).receiver_address).toBe('Example Street 1\nZZ9 9ZZ Example City');
    for (const postalCode of ['', '-', 'N/A', '00000', null]) expect(read({ postalCode }), String(postalCode)).not.toHaveProperty('receiver_address');
  });

  it('keeps the oldest scans of a long history', () => {
    const items = Array.from({ length: 60 }, (_, index) => (
      { createTime: `2026-08-01 10:${String(index).padStart(2, '0')}:00`, timeZone: '+08:00', content: `Example scan ${index}` }));
    const { events } = parseSunYouTrackingResponse(withItem({ result: { origin: { items } } }), 'SYGB000000001');
    expect(events).toHaveLength(60);
    expect(events!.at(-1)).toMatchObject({ description: 'Example scan 0', time: '2026-08-01T10:00:00+08:00' });
  });
  const scan = (eventCode: string, content: string) => ({
    result: { origin: { items: [{ createTime: '2026-08-15 22:41:52', timeZone: '+01:00', eventCode, content }] } },
  });

  it('stages every scan by its own code and keeps the code', () => {
    const result = parseSunYouTrackingResponse(coded, 'SYGB000000001');
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['Delivered_Doorstep', 'delivered'],
      ['OutForDelivery', 'out_for_delivery'],
      ['ClearanceSuccessed', 'in_transit'],
      ['ClearanceProcess', 'customs'],
      ['Dispatch', 'in_transit'],
      ['InboundScan', 'accepted'],
      ['PreAlert', 'registered'],
    ]);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      delivered_at: '2026-08-19T12:26:09+01:00',
      destination_country: 'GB',
      delivery_carrier: 'royal-mail',
      delivery_tracking_number: 'ZZ000000005GB',
    });
  });

  it('lets the newest scan code refine the generic in-transit display status', () => {
    const result = parseSunYouTrackingResponse(
      withItem({ displayStatus: '1', ...scan('ClearanceProcess', 'Customs Clearance In Process') }),
      'SYGB000000001',
    );
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', events: [{ stage: 'customs' }] });
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads the second delivery round as out for delivery', () => {
    const result = parseSunYouTrackingResponse(
      withItem({ displayStatus: '1', ...scan('OutForDelivery_Second', 'Delivery in progress, second attempt') }),
      'SYGB000000001',
    );
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', events: [{ provider_code: 'OutForDelivery_Second', stage: 'out_for_delivery' }] });
    expect(statusMap.stage('OutForDelivery_Second', 'delivery in progress, second attempt')).toBe('out_for_delivery');
  });

  it('reads a regional forwarding centre’s departure as in transit', () => {
    const result = parseSunYouTrackingResponse(withItem({ displayStatus: '1', ...scan('RegionalTransferDepart', 'Departed From The Regional Forwarding Center') }), 'SYGB000000001');
    expect(result).toMatchObject({ current_stage: 'in_transit', events: [{ provider_code: 'RegionalTransferDepart', stage: 'in_transit' }] });
    expect(statusMap.stage('RegionalTransferDepart', 'departed from the regional forwarding center')).toBe('in_transit');
  });

  it('reads the generic in-transit code as in transit', () => {
    const result = parseSunYouTrackingResponse(withItem({ displayStatus: '1', ...scan('InTransit', 'The shipment is in transit') }), 'SYGB000000001');
    expect(result).toMatchObject({ current_stage: 'in_transit', events: [{ provider_code: 'InTransit', stage: 'in_transit' }] });
    expect(statusMap.stage('InTransit', 'the shipment is in transit')).toBe('in_transit');
  });

  it('falls back to the display status for a code it does not know', () => {
    const result = parseSunYouTrackingResponse(
      withItem({ displayStatus: '3', ...scan('SomethingNew', 'Delivery attempt failed') }),
      'SYGB000000001',
    );
    expect(result).toMatchObject({
      status: 'exception',
      current_stage: 'failed_attempt',
      events: [{ provider_code: 'SomethingNew', stage: 'failed_attempt' }],
    });
  });

  it('names no export post: the hand-off goes by destination', () => {
    // SunYou names China Post, with its own postal number, for a parcel to Japan.
    const reference = 'LP000000005CN';
    expect(isValidS10TrackingNumber(reference)).toBe(true);
    const result = parseSunYouTrackingResponse(withItem({
      dstCountry: 'JP', carrierName: 'China Post', carrierWebsite: 'https://www.ems.com.cn/', trackingNumber: reference,
    }), 'SYGB000000001');
    expect(result).toMatchObject({ destination_country: 'JP', delivery_tracking_number: reference });
    expect(result.delivery_carrier).toBeUndefined();
    expect(deliveryHandoff('sunyou', 'SYGB000000001', result)).toEqual({ carrier: 'japan-post', number: reference, basis: 'destination' });
    // With no national post for the destination, the number's issuer takes it.
    const elsewhere = parseSunYouTrackingResponse(withItem({
      dstCountry: 'TV', carrierName: 'China Post', carrierWebsite: 'https://www.ems.com.cn/', trackingNumber: reference,
    }), 'SYGB000000001');
    expect(elsewhere.delivery_carrier).toBeUndefined();
    expect(deliveryHandoff('sunyou', 'SYGB000000001', elsewhere)).toEqual({ carrier: 'china-post', number: reference, basis: 'reference' });
  });

  it('names no carrier that does not serve the destination', () => {
    const result = parseSunYouTrackingResponse(withItem({ dstCountry: 'FR' }), 'SYGB000000001');
    expect(result.delivery_tracking_number).toBe('ZZ000000005GB');
    expect(result.delivery_carrier).toBeUndefined();
    const usps = { carrierName: 'USPS', carrierWebsite: 'https://www.usps.com/', trackingNumber: '9214490000000000000003' };
    const domestic = parseSunYouTrackingResponse(withItem({ dstCountry: 'US', ...usps }), 'SYGB000000001');
    expect(domestic.delivery_carrier).toBe('usps');
    // Not a postal number, so only the countries USPS serves keep it out of Canada.
    const abroad = parseSunYouTrackingResponse(withItem({ dstCountry: 'CA', ...usps }), 'SYGB000000001');
    expect(abroad).toMatchObject({ destination_country: 'CA', delivery_tracking_number: '9214490000000000000003' });
    expect(abroad.delivery_carrier).toBeUndefined();
    const unknown = parseSunYouTrackingResponse(withItem({ dstCountry: undefined }), 'SYGB000000001');
    expect(unknown.delivery_carrier).toBeUndefined();
  });

  it('leaves a name the catalog cannot place at the destination to the reference', () => {
    const last = (item: Record<string, unknown>) => parseSunYouTrackingResponse(withItem(item), 'SYGB000000001').delivery_carrier;
    const gofo = { dstCountry: 'US', carrierName: 'GOFO', carrierWebsite: 'https://www.gofoexpress.us', trackingNumber: 'GFUS00000000000001' };
    expect(last(gofo)).toBe('gofo');
    expect(last({ dstCountry: 'CL', carrierName: 'correos', carrierWebsite: 'http://www.correos.cl/', trackingNumber: 'RX000000005CL' })).toBe('correos-chile');
    // Without a name, or for a country the network does not serve, nothing is said.
    expect(last({ ...gofo, carrierName: '' })).toBeUndefined();
    expect(last({ ...gofo, dstCountry: 'JP' })).toBeUndefined();
  });

  it('keeps the reference but names no carrier whose detection does not offer it', () => {
    const result = parseSunYouTrackingResponse(withItem({ trackingNumber: 'AB12' }), 'SYGB000000001');
    expect(result.delivery_tracking_number).toBe('AB12');
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('reports no handoff when the reference is the shipment itself', () => {
    const result = parseSunYouTrackingResponse(withItem({ trackingNumber: 'sygb000000001' }), 'SYGB000000001');
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.delivery_carrier).toBeUndefined();
  });
});

describe('SunYou scan places', () => {
  const place = (office: string, rest: Record<string, unknown> = {}, dstCountry = 'US') => parseSunYouTrackingResponse({ data: [{
    orderNo: 'SYGB000000001', displayStatus: '1', has: true, dstCountry,
    result: { origin: { items: [{ createTime: '2026-08-15 22:41:52', timeZone: '+01:00', eventCode: 'OutForDelivery', content: 'Out For Delivery', office, ...rest }] } },
  }] }, 'SYGB000000001').events?.[0]?.location;

  it.each([
    ['US,Miami, FL, US, 33166', { country: 'US', city: 'Miami, FL, US' }, 'US', 'Miami, FL, 33166, US'],
    ['CA, ON, MISSISSAUGA', { country: 'CA', city: 'MISSISSAUGA' }, 'CA', 'MISSISSAUGA, ON, CA'],
    ['ANTIOCH, TN 37013', { country: 'US', city: 'ANTIOCH' }, 'US', 'ANTIOCH, TN 37013, US'],
    ['WEST CHICAGO, IL, US', { country: 'US' }, 'US', 'WEST CHICAGO, IL, US'],
    ['Machelen, Belgium', { country: 'BE', city: 'Machelen' }, 'BE', 'Machelen, Belgium'],
    ['Zoersel Mail, 10900, ZOERSEL, 2980', { city: 'Zoersel Mail' }, 'BE', 'Zoersel Mail, ZOERSEL, 2980, BE'],
    ['Newark', {}, 'US', 'Newark, US'],
    ['Bulgaria', {}, 'BG', 'Bulgaria'],
    ['DE', { country: 'DE' }, 'DE', 'DE'],
    ['Luxembourg, LU', { country: 'LU' }, 'LU', 'Luxembourg, LU'],
    ['Atlanta, Georgia', { country: 'US' }, 'US', 'Atlanta, Georgia, US'],
  ])('reads the office %s as town then country', (office, rest, destination, expected) => {
    expect(place(office, rest, destination)).toBe(expected);
  });

  it('shows no place for an office number, and none where SunYou names no office', () => {
    expect(place('1622')).toBe('');
    expect(place('', { country: 'US' })).toBe('');
  });

  it('adds the destination to a last-mile scan only', () => {
    expect(place('Shenzhen', { eventCode: 'InboundScan' })).toBe('Shenzhen');
    expect(place('Shenzhen', { eventCode: 'InboundScan', country: 'CN' })).toBe('Shenzhen, CN');
    expect(place('Venlo, Netherlands', { eventCode: 'HandoverLastMile' }, 'BE')).toBe('Venlo, Netherlands');
    expect(place('Newark', {}, '')).toBe('Newark');
  });
});

describe('SunYou stored scans', () => {
  const policy = sameInstantIdentityPolicy('sunyou', { supportsScanMatching: true });
  const stored = { stage: 'in_transit', description: 'Acceptance, Sent To Example Land', location: '', providerCode: '' };
  const incoming = { ...stored, stage: 'accepted', providerCode: 'InboundScan' };

  it('lets a scan stored before its code was kept take the code and its stage', () => {
    expect(sameInstantIdentityPolicy('sunyou')).toBeUndefined();
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, providerCode: 'InboundScan', stage: 'accepted' })).toBe(true);
  });

  it('lets the departure stored with its last-mile number take the shorter wording', () => {
    const departed = { stage: 'in_transit', location: '', providerCode: 'Dispatch', description: 'Departed Sunyou Facility, Carrier Tracking Number:  ZZ000000005GB' };
    expect(policy?.matches?.({ ...departed, description: 'Departed Sunyou Facility' }, departed)).toBe(true);
    expect(policy?.matches?.({ ...departed, description: 'Departed Sunyou Facility', providerCode: 'InboundScan' }, departed)).toBe(false);
  });

  it('lets a scan stored without its place take the place, and keeps two places apart', () => {
    expect(policy?.matches?.({ ...incoming, location: 'Newark, US' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'Newark, US' }, { ...stored, location: 'Fremont, US' })).toBe(false);
  });

  it('keeps other scans apart', () => {
    for (const different of [
      { ...stored, providerCode: 'PreAlert' },
      { ...stored, description: 'Pre-Shipment Info Sent To Example Land' },
      { ...stored, location: 'Example City' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, stored)).toBe(false);
  });
});
