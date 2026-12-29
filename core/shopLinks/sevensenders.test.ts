import { describe, expect, it } from 'vitest';
import { resolveShopTrackingLink, shopTrackingLink, shopTrackingLinks } from './index.js';
import { sevenSendersReplyOrder, sevenSendersReplyParcels } from './sevensenders.js';

// Synthetic: a page id, order ids and numbers in the shapes Seven Senders' tracking page writes and answers.
const PAGE = '00000000-0000-4000-8000-000000000000';
const ORDER = '10000000000000001';
const LINK = `https://trackingpages.com/${PAGE}/${ORDER}`;
const API = 'https://tracking-page-api.track.aws.sevensenders.com/tracking-pages';
const DHL = '00340000000000000001';
const UPS = '1Z999AA10123456784';

function answering(answer: () => Response) {
  const requests: { url: string; headers: unknown }[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    requests.push({ url: String(input), headers: init?.headers });
    return answer();
  }) as typeof fetch;
  return { requests, fetcher };
}
const status = (code: number) => () => new Response(null, { status: code });
const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

const event = (icon: string, date = '2030-06-04T11:42:37+02:00') => ({ message: 'An event', date, icon, description: '' });
const shipment = (number: string, carrier: Record<string, unknown>, icon = 'hub-scan', extra: Record<string, unknown> = {}) => ({
  id: 100000001, lastEvent: event(icon), isReturnParcel: false, estimatedTimeOfArrival: null,
  carrier: { name: 'DHL', countryCode: 'de', trackingCode: number, trackingUrl: null, logoUrl: null, ...carrier },
  statusTimeline: [], carrierMessages: [], ...extra,
});
const reply = (icon: string, ...shipments: unknown[]) => ({
  settings: { status: 'published', widgets: [] },
  tracking: {
    language: 'en', locale: 'en-GB', isDummy: false, shipments,
    order: { id: '900000001', lastEvent: event(icon, '2030-06-03T14:21:53+00:00'), promisedDeliveryDate: '2030-06-06T00:00:00+00:00' },
  },
});

describe('Seven Senders tracking pages', () => {
  it('knows a page\'s link, without the postcode it can end with', () => {
    const link = { platform: 'sevensenders', url: LINK };
    for (const url of [LINK, `${LINK}/`, `${LINK}/00000`, `${LINK}?language=de`, `http://www.trackingpages.com/${PAGE}/${ORDER}`]) {
      expect(shopTrackingLink(url), url).toEqual(link);
    }
    expect(shopTrackingLinks(`<a href="${LINK}/00000">Sendung verfolgen</a> Tracking-ID: ${ORDER}`)).toEqual([link]);
    for (const order of ['1-00000001', '00000000-0000-4000-8000-000000000001', 'DE1000.1']) {
      expect(shopTrackingLink(`https://trackingpages.com/${PAGE}/${order}`), order).toMatchObject({ platform: 'sevensenders' });
    }
  });

  it('takes no link that names no order: a template\'s own words, a page alone, another host', () => {
    for (const url of [
      `https://trackingpages.com/${PAGE}/<orderId>`, `https://trackingpages.com/${PAGE}/%trackid%`, `https://trackingpages.com/${PAGE}/ORDERID`,
      `https://trackingpages.com/${PAGE}`, `https://trackingpages.com/${PAGE}/`, 'https://trackingpages.com/robots.txt',
      `https://shop.trackingpages.com/${PAGE}/${ORDER}`, `https://trackingpages.com.example.org/${PAGE}/${ORDER}`,
    ]) expect(shopTrackingLink(url), url).toBeUndefined();
  });

  it('asks the page\'s API for the order alone and reads each parcel, returns left out', async () => {
    const { requests, fetcher } = answering(json(reply('shipped',
      shipment(DHL, { trackingUrl: `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${DHL}` }, 'delivery-success'),
      shipment(UPS, { name: 'UPS' }),
      shipment('00340000000000000002', {}, 'return-warehouse', { isReturnParcel: true }),
    )));
    await expect(resolveShopTrackingLink(`${LINK}/00000`, { fetcher, userAgent: 'Example/1.0' })).resolves.toEqual({
      platform: 'sevensenders', status: 'resolved',
      parcels: [
        { trackingNumber: DHL, carrier: 'dhl', confidence: 'high', stage: 'delivered', stageAt: '2030-06-04T09:42:37.000Z' },
        { trackingNumber: UPS, carrier: 'ups', confidence: 'high', stage: 'shipped', stageAt: '2030-06-04T09:42:37.000Z' },
      ],
      order: { stage: 'shipped', stageAt: '2030-06-04T09:42:37.000Z' },
    });
    expect(requests).toEqual([{ url: `${API}/${PAGE}/${ORDER}?language=en`, headers: { 'Accept': 'application/json', 'User-Agent': 'Example/1.0' } }]);
  });

  it('names the carrier by its name and country where its link is not read, unless the number is surely another\'s', () => {
    const carrier = (number: string, given: Record<string, unknown>) => (sevenSendersReplyParcels(reply('shipped', shipment(number, given))) as { carrier: string }[])[0]!.carrier;
    const at = 'https://www.post.at/sendungsverfolgung.php/details?pnum1=1000000000000000000000';
    expect(carrier('1000000000000000000000', { name: 'Austrian Post', countryCode: 'at', trackingUrl: at })).toBe('austrian-post');
    expect(carrier('01000000000000', { name: 'DPD', countryCode: 'de' })).toBe('dpd-de');
    expect(carrier('01000000000000', { name: 'DPD', countryCode: 'at' })).toBe('dpd-at');
    expect(carrier(UPS, { name: 'DPD', countryCode: 'de' })).toBe('ups');
    // "DHL" in France names no one carrier of the catalog, nor do words that are no country's code.
    expect(carrier('01000000000000', { name: 'DPD', countryCode: 'unknown' })).toBe('unknown');
    expect(carrier('SYNTH1234567', { countryCode: 'fr' })).toBe('unknown');
    expect(carrier('SYNTH1234567', { name: null, countryCode: null })).toBe('unknown');
  });

  it('says why a page names no parcel', async () => {
    const resolve = async (answer: () => Response) => resolveShopTrackingLink(LINK, { fetcher: answering(answer).fetcher });
    const none = (reason: string) => ({ platform: 'sevensenders', status: 'unresolved', reason });
    // An id the page does not know, and the sample order its preview shows.
    await expect(resolve(json({ settings: {}, tracking: null }))).resolves.toEqual(none('not_found'));
    const sample = reply('shipped', shipment(UPS, { name: 'UPS' }));
    await expect(resolve(json({ ...sample, tracking: { ...sample.tracking, isDummy: true } }))).resolves.toEqual(none('not_found'));
    // An order that ended a while ago stays without its shipments.
    await expect(resolve(json(reply('completed')))).resolves.toEqual(none('not_found'));
    await expect(resolve(json(reply('returned', shipment(DHL, {}, 'return-warehouse', { isReturnParcel: true }))))).resolves.toEqual(none('not_found'));
    // Before the shop ships.
    await expect(resolve(json(reply('prepared')))).resolves.toEqual({ ...none('no_tracking_yet'), order: { stage: 'preparing', stageAt: '2030-06-03T14:21:53.000Z' } });
    await expect(resolve(json(reply('created', shipment('', {}, 'new'))))).resolves.toEqual({
      ...none('no_tracking_yet'), order: { stage: 'preparing', stageAt: '2030-06-04T09:42:37.000Z' },
    });
    await expect(resolve(status(404))).resolves.toEqual(none('not_found'));
    await expect(resolve(status(403))).resolves.toEqual(none('refused'));
    await expect(resolve(status(429))).resolves.toEqual(none('rate_limited'));
    for (const body of [{}, { tracking: {} }, null, 'text']) await expect(resolve(json(body))).resolves.toEqual(none('unavailable'));
    await expect(resolve(() => new Response('<html></html>'))).resolves.toEqual(none('unavailable'));
    await expect(resolve(() => { throw new TypeError('fetch failed'); })).resolves.toEqual(none('unavailable'));
    const stopped = AbortSignal.abort(new Error('stopped'));
    await expect(resolveShopTrackingLink(LINK, { signal: stopped, fetcher: answering(() => { throw stopped.reason; }).fetcher })).rejects.toThrow('stopped');
  });

  it('dates a stage only by a carrier\'s own offset, and the order by its least advanced parcel', () => {
    const given = (icon: string, date: string) => (sevenSendersReplyParcels(reply('shipped', shipment(UPS, { name: 'UPS' }, icon, { lastEvent: event(icon, date) }))) as object[])[0];
    expect(given('delivery-active', '2030-06-04T07:29:31+01:00')).toMatchObject({ stage: 'out_for_delivery', stageAt: '2030-06-04T06:29:31.000Z' });
    expect(given('delivery-active', '2030-06-04T07:29:31+00:00')).toEqual({ trackingNumber: UPS, carrier: 'ups', confidence: 'high', stage: 'out_for_delivery' });
    expect(given('lost', '2030-06-04T07:29:31+02:00')).toEqual({ trackingNumber: UPS, carrier: 'ups', confidence: 'high' });
    expect(sevenSendersReplyOrder(reply('completed', shipment(DHL, {}, 'delivery-success'), shipment(UPS, {}, 'delivery-active')))).toMatchObject({ stage: 'out_for_delivery' });
    expect(sevenSendersReplyOrder(reply('refunded'))).toBeUndefined();
    // A label made before the order was cancelled, and a parcel whose latest event shows no stage.
    expect(sevenSendersReplyOrder(reply('cancelled', shipment('', {}, 'new')))).toEqual({ stage: 'cancelled', stageAt: '2030-06-03T14:21:53.000Z' });
    expect(sevenSendersReplyOrder(reply('completed', shipment('', {}, 'lost')))).toEqual({ stage: 'delivered', stageAt: '2030-06-03T14:21:53.000Z' });
    expect(sevenSendersReplyOrder(null)).toBeUndefined();
  });
});
