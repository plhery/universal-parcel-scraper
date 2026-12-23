import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { TrackingInput } from '../../core/adapter/index.js';
import { CARRIERS } from '../../core/catalog/index.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { readTrackYourParcelUrl } from '../../core/catalog/urls.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import { TRACK_YOUR_PARCEL_PAGE } from './number.js';
import { trackYourParcelStage } from './status.js';
import { parseTrackYourParcel, trackYourParcelPages } from './trackyourparcel.js';

const page = (name: string) => readFileSync(new URL(`./fixtures/trackyourparcel-${name}.html`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const pages = (...bodies: string[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const body of bodies) fetcher.mockResolvedValueOnce(html(body));
  return fetcher;
};
const track = (fetcher: typeof fetch, input: TrackingInput) =>
  adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track(input);
const asked = (fetcher: ReturnType<typeof pages>) => fetcher.mock.calls.map(([url]) => String(url));

const NOTHING = '<html><body><div class="semibold">Order Information</div><p>No information available</p></body></html>';
const DENIED = '<html><body><h1>Access denied</h1></body></html>';
const EMPTY = '<html><body><div><div class="semibold">Parcel information</div>Order number: <br></div></body></html>';

const ORDER = '7655171001';
const TYP = 'TYPQWZ600072606';
const LINK = `https://www.trackyourparcel.eu/?KC=${ORDER}&AN=r1W1eqcj8tv`;

describe('TrackYourParcel pages', () => {
  it('opens a shop’s link as it is kept, through the supplied transport', async () => {
    const fetcher = pages(page('delivered'));
    await expect(track(fetcher, { number: ORDER, trackingUrl: `http://trackyourparcel.eu/index.php?kc=${ORDER}&an=r1W1eqcj8tv&ABC=ABC1&utm_source=mail` }))
      .resolves.toMatchObject({ current_stage: 'delivered', delivery_carrier: 'inpost', delivery_tracking_number: 'JJD0002232272384382' });
    expect(asked(fetcher)).toEqual([LINK]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('asks for its own number with the delivery country and postcode, and writes a hyphenated postcode both ways', async () => {
    const once = pages(page('delivered'));
    await expect(track(once, { number: 'typqwz600072606', postcode: 'hx5 0qa', postcodeCountry: 'GB' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(asked(once)).toEqual([`${TRACK_YOUR_PARCEL_PAGE}?country=GBR&orderref=${TYP}&postcode=HX5+0QA`]);

    const twice = pages(NOTHING, page('delivered'));
    await expect(track(twice, { number: TYP, postcode: '1000001', postcodeCountry: 'PT' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(asked(twice).map((url) => new URL(url).searchParams.get('postcode'))).toEqual(['1000001', '1000-001']);

    const forms = (postcode: string, postcodeCountry?: string) => trackYourParcelPages({ number: TYP, postcode, postcodeCountry }, 'US')
      .map((url) => [new URL(url).searchParams.get('country'), new URL(url).searchParams.get('postcode')].join(' '));
    expect(forms('00-001', 'PL')).toEqual(['POL 00-001', 'POL 00001']);
    expect(forms('1010', 'AT')).toEqual(['AUT 1010']);
    // A caller names a postcode's country only when it is not the carrier's first.
    expect(forms('10001')).toEqual(['USA 10001']);
  });

  it('asks for the postcode its own number needs, and refuses a link or a number it cannot open, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(track(fetcher, { number: TYP })).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    await expect(track(fetcher, { number: TYP, postcode: '!' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(fetcher, { number: TYP, postcode: '1010', postcodeCountry: 'ZZ' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(fetcher, { number: TYP, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(fetcher, { number: ORDER })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps a page that shows nothing apart from a check, a moved page and a changed one', async () => {
    for (const body of [NOTHING, DENIED, EMPTY]) {
      await expect(track(pages(body), { number: ORDER, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    }
    await expect(track(pages('<title>Just a moment...</title>'), { number: ORDER, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(pages('<html><body>Sample page</body></html>'), { number: ORDER, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(vi.fn<typeof fetch>().mockResolvedValue(html('', { status: 302, headers: { Location: TRACK_YOUR_PARCEL_PAGE } })),
      { number: ORDER, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'transport' });
    for (const changed of [
      page('delivered').replaceAll(ORDER, '7655171002').replaceAll(TYP, 'TYPQWZ600072607'),
      page('delivered').replace('20/04/2026 12:13', '2026-04-20'),
      page('delivered').replace('<span class="semibold">Delivered</span>', ''),
    ]) expect(() => parseTrackYourParcel(changed, ORDER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('TrackYourParcel histories', () => {
  it('reads the scans as the last-mile carrier’s wall clocks, with its number, by any of the parcel’s references', () => {
    for (const number of [ORDER, TYP, 'JJD0002232272384382']) {
      const result = parseTrackYourParcel(page('delivered'), number);
      expect(result, number).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Your parcel has been delivered.',
        last_update: null, last_update_local: '2026-04-20T12:13:00', weight_kg: 2.08, delivery_carrier: 'inpost', delivery_tracking_number: 'JJD0002232272384382' });
      expect(result).not.toHaveProperty('delivered_at');
      expect(result).not.toHaveProperty('receiver_address');
    }
    expect(parseTrackYourParcel(page('delivered'), ORDER).events!.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-04-20T12:13:00', 'Delivered', 'delivered'],
      ['2026-04-20T09:55:00', 'Out for Delivery', 'out_for_delivery'],
      ['2026-04-20T09:54:00', 'Out for Delivery', 'out_for_delivery'],
      ['2026-04-20T08:58:00', 'Out for Delivery', 'out_for_delivery'],
      // Yodel's depot, under the same heading as its driver.
      ['2026-04-20T04:11:00', 'Out for Delivery', 'in_transit'],
      ['2026-04-18T17:22:00', 'In Transit', 'in_transit'],
      ['2026-04-18T16:46:00', 'In Transit', 'in_transit'],
      ['2026-04-17T23:00:00', 'B2C Clearance 4', 'in_transit'],
      ['2026-04-17T10:10:00', 'Customs Clearance', 'customs'],
      ['2026-04-17T08:51:00', 'B2C Clearance 4', 'in_transit'],
      ['2026-04-16T16:48:00', 'Shipped', 'in_transit'],
      ['2026-04-16T15:03:00', 'Ready to Ship', 'registered'],
      ['2026-04-16T00:00:00', 'Carrier Prealert', 'registered'],
    ]);
  });

  it('marks the way back to the shop once the last-mile carrier sends the parcel back', () => {
    const result = parseTrackYourParcel(page('returned'), '260728221942872');
    expect(result).toMatchObject({ current_stage: 'returned', delivery_carrier: 'bring-posten', delivery_tracking_number: '373165001923888066' });
    const events = result.events!;
    const back = events.findIndex((event) => event.provider_code === 'Unknown Return');
    expect(events[back]).toMatchObject({ stage: 'exception', return_state: 'under_way', description: 'Returned to sender' });
    expect(events[back]).not.toHaveProperty('provider_leg');
    expect(events.slice(0, back).every((event) => event.provider_leg === 'return')).toBe(true);
    expect(events.slice(back + 1).some((event) => event.provider_leg)).toBe(false);
    // The moves, the round, Bring's delivery and the warehouse are the way back, which ends once the shop has the parcel.
    expect(events.slice(0, back).map((event) => event.stage)).toEqual(['returned', ...Array(back - 1).fill('exception')]);
    const plain = parseTrackYourParcel(page('returned').replace('Delivered return', 'Delivered'), '260728221942872');
    expect(plain.events![2]).toMatchObject({ provider_code: 'Delivered', stage: 'exception', provider_leg: 'return' });
  });

  it('gives how far a parcel without scans is, and the address a signed link shows', () => {
    expect(parseTrackYourParcel(page('created'), 'TYPFQCU00494953')).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Order Created', last_update: null, summary_only: true, weight_kg: 0.136, events: [] });
    expect(() => parseTrackYourParcel(page('created').replaceAll('step-name active', 'step-name'), 'TYPFQCU00494953'))
      .toThrow(NoHistoryError);
    expect(parseTrackYourParcel(page('address'), '0000000001')).toMatchObject({ current_stage: 'delivered', receiver_name: 'Alex Example',
      receiver_address: 'Sample Street 12\n1234 AB EXAMPLE TOWN', destination_country: 'NL',
      delivery_carrier: 'dhl-ecommerce-nl', delivery_tracking_number: '3SABCM000000001' });
  });

  it('proposes only a carrier the catalog tracks whose rule fits the number', () => {
    for (const changed of [
      page('delivered').replaceAll('Yodel (N)', 'Sample Courier').replaceAll('yodel.net.cn', 'example.com'),
      page('delivered').replaceAll('JJD0002232272384382', 'SAMPLE0001'),
    ]) expect(parseTrackYourParcel(changed, ORDER)).not.toHaveProperty('delivery_carrier');
  });

  it('stages a heading it never recorded by its words', () => {
    expect(trackYourParcelStage('Sample Heading', 'Out for delivery')).toMatchObject({ stage: 'out_for_delivery' });
    expect(trackYourParcelStage('In Transit', 'Sample words')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(trackYourParcelStage('Sample Heading', 'Sample words')).toBeNull();
  });
});

describe('TrackYourParcel numbers and links', () => {
  it('names Maersk eCommerce for TrackYourParcel’s own numbers, whose page is TrackYourParcel’s', () => {
    expect(detectCarrierMatch(TYP)).toMatchObject({ carrier: 'maersk-ecommerce', confidence: 'high' });
    expect(detectCarrierMatch('TYPAB100000001').candidates ?? []).not.toContain('maersk-ecommerce');
    expect(CARRIERS['maersk-ecommerce'].trackingUrl?.(TYP)).toBe(TRACK_YOUR_PARCEL_PAGE);
    expect(CARRIERS['maersk-ecommerce'].trackingUrl?.('1MEXAMPLE0012345678')).toBe('https://www.maersk.com/tracking/parcel/1MEXAMPLE0012345678');
  });

  it('reads a shop’s link with its codes, and leaves one that opens nothing', () => {
    const signed = `https://www.trackyourparcel.eu/index.php?ABC=&KC=${ORDER}&AN=r1W1eqcj8tv&HASH=${'0a'.repeat(20)}`;
    expect(parseTrackingInput(signed)).toMatchObject({ carrier: 'maersk-ecommerce', source: 'link', trackingNumber: ORDER, trackingUrl: signed });
    expect(normalizeCarrierInputs('maersk-ecommerce', ORDER, signed, '').trackingUrl).toBe(`${LINK}&HASH=${'0a'.repeat(20)}`);
    const form = `https://www.trackyourparcel.eu/?country=PRT&orderref=${TYP}&postcode=1000-001`;
    expect(parseTrackingInput(form)).toMatchObject({ carrier: 'maersk-ecommerce', source: 'link', trackingNumber: TYP, trackingUrl: form });
    for (const url of ['https://www.trackyourparcel.eu/', `https://www.trackyourparcel.eu/?KC=${ORDER}`, `https://www.trackyourparcel.eu/?country=PRT&orderref=${ORDER}`,
      `https://www.trackyourparcel.eu/faq?KC=${ORDER}&AN=r1W1eqcj8tv`]) {
      expect(parseTrackingInput(url), url).not.toMatchObject({ source: 'link', carrier: 'maersk-ecommerce' });
    }
  });

  it('keeps what the page needs of a link, and refuses one for another number or site', () => {
    expect(readTrackYourParcelUrl(`https://trackyourparcel.eu/showparcelinfo.asp?AN=r1W1eqcj8tv&KC=AB-0001-x&HASH=nohash`, 'AB0001X'))
      .toEqual({ url: `${TRACK_YOUR_PARCEL_PAGE}?KC=AB-0001-x&AN=r1W1eqcj8tv`, reference: 'AB-0001-x' });
    for (const url of ['nonsense', LINK.replace('trackyourparcel.eu', 'example.com'), LINK.replace('/?', '/faq?'), `${LINK}&KC=${ORDER}`,
      LINK.replace(ORDER, '7655171002'), LINK.replace(/&AN=.*/, ''), `${TRACK_YOUR_PARCEL_PAGE}?country=PRT&orderref=${ORDER}`]) {
      expect(() => readTrackYourParcelUrl(url, ORDER), url).toThrow(TypeError);
    }
  });

  it('gives the tracker a shop’s link with the parcel', async () => {
    const fetcher = pages(page('delivered'));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: ORDER, carrier: 'maersk-ecommerce', trackingUrl: LINK }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'maersk-ecommerce', source: 'maersk-ecommerce', result: { current_stage: 'delivered' } });
    // The tracker asks the last-mile carrier afterwards.
    expect(asked(fetcher)[0]).toBe(LINK);
  });
});
