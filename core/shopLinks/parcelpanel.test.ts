import { describe, expect, it } from 'vitest';
import { resolveShopTrackingLink, shopTrackingLink } from './index.js';
import { parcelPanelReplyOrder, parcelPanelReplyParcels } from './parcelpanel.js';

// Synthetic: shops, order numbers and buyers in the shapes ParcelPanel's page writes into its address.
const PAGE = 'https://www.example-shop.com/apps/parcelpanel';
const TOKEN = 'gro.elpmaxe_-_reyub';
const UPS = '1Z999AA10123456784';
const DHL = '00340000000000000001';
const API = 'https://pp-proxy.parcelpanel.com/api/v2/tracking-info';

function recording(answers: [prefix: string, answer: () => Response][]) {
  const requests: string[] = [];
  const fetcher = (async (input: string | URL) => {
    const url = String(input);
    requests.push(url);
    const answer = answers.find(([prefix]) => url.startsWith(prefix));
    if (!answer) throw new Error(`unexpected request ${url}`);
    return answer[1]();
  }) as typeof fetch;
  return { requests, fetcher };
}

const status = (code: number) => () => new Response(null, { status: code });
const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
/** A Shopify shop's page, which names its myshopify domain. */
const page = (domain: string) => () => new Response(
  `<html><head><script>var Shopify = Shopify || {};\nShopify.shop = "${domain}";</script></head><body><div id="pp-tracking-page-app"></div></body></html>`,
  { status: 200, headers: { 'Content-Type': 'text/html' } },
);
const shipment = (number: string, code: number, extra: Record<string, unknown> = {}) => ({
  track_number: number, carrier_name: '', companyCode: '', url: '', status_num: { status: code, name: '' }, order_created_at: '2030-01-02T09:30:00-05:00', ...extra,
});
const reply = (...tracking: unknown[]) => ({ code: 200, msg: 'Successfully', data: { tracking, order: '#1001', email: 'buyer@example.org' } });

describe('ParcelPanel tracking pages', () => {
  it('knows a shop\'s ParcelPanel page, under a language or not', () => {
    expect(shopTrackingLink(`${PAGE}?order=1001&token=${TOKEN}`)).toEqual({ platform: 'parcelpanel', shop: 'example-shop.com', url: `${PAGE}?order=1001&token=${TOKEN}` });
    expect(shopTrackingLink('https://example-shop.myshopify.com/en-de/apps/parcelpanel?order=1001')).toMatchObject({ platform: 'parcelpanel', shop: 'example-shop' });
  });

  it('asks an order as the page does, with the shop\'s domain its page names, once', async () => {
    const { requests, fetcher } = recording([
      [PAGE, page('example-shop.myshopify.com')],
      [API, json(reply(
        shipment(UPS, 2, { carrier_name: 'UPS', companyCode: 'ups', url: `https://www.ups.com/track?tracknum=${UPS}` }),
        shipment(DHL, 4, { carrier_name: 'DHL Paket', companyCode: 'dhlparcel' }),
        shipment('', 1001),
      ))],
    ]);
    await expect(resolveShopTrackingLink(`${PAGE}?order=%231001&token=${TOKEN}`, { fetcher })).resolves.toEqual({
      platform: 'parcelpanel', shop: 'example-shop.com', status: 'resolved',
      parcels: [
        { trackingNumber: UPS, carrier: 'ups', confidence: 'high', courierCode: 'ups', stage: 'shipped' },
        { trackingNumber: DHL, carrier: 'dhl', confidence: 'high', courierCode: 'dhlparcel', stage: 'delivered' },
      ],
      // The part not shipped yet holds the order back.
      order: { number: '#1001', placedAt: '2030-01-02T14:30:00.000Z', stage: 'ordered' },
    });
    expect(requests).toEqual([PAGE, `${API}?order=%231001&email=buyer%40example.org&shop=example-shop.myshopify.com&lang=en`]);
    // Older links write the email as it is, and a phone number needs no reversing.
    await resolveShopTrackingLink(`${PAGE}?order=1002&email=buyer%40example.org`, { fetcher });
    await resolveShopTrackingLink(`${PAGE}?order=1002&token=15550100000`, { fetcher });
    expect(requests.slice(2)).toEqual([
      `${API}?order=1002&email=buyer%40example.org&shop=example-shop.myshopify.com&lang=en`,
      `${API}?order=1002&email=15550100000&shop=example-shop.myshopify.com&lang=en`,
    ]);
  });

  it('sends a signed link\'s token or signature in place of the buyer', async () => {
    const own = 'https://signing-shop.myshopify.com/apps/parcelpanel';
    const { requests, fetcher } = recording([[API, json(reply(shipment(UPS, 3)))]]);
    const token = 'Ab1_-'.repeat(10);
    const signature = '0123456789abcdef'.repeat(4);
    await expect(resolveShopTrackingLink(`${own}?cwtrk_token=${token}`, { fetcher })).resolves.toMatchObject({ status: 'resolved', parcels: [{ trackingNumber: UPS, stage: 'out_for_delivery' }] });
    await resolveShopTrackingLink(`${own}?order=1001&cwtrk_sig=${signature}`, { fetcher });
    expect(requests).toEqual([
      `${API}?cwtrk_token=${token}&shop=signing-shop.myshopify.com&lang=en`,
      `${API}?order=1001&cwtrk_sig=${signature}&shop=signing-shop.myshopify.com&lang=en`,
    ]);
  });

  it('reads a number the page searched with no request, whatever stands beside it', async () => {
    const { requests, fetcher } = recording([]);
    await expect(resolveShopTrackingLink(`${PAGE}?nums=${UPS}&order=1001&token=${TOKEN}`, { fetcher })).resolves.toMatchObject({
      status: 'resolved', parcels: [{ trackingNumber: UPS, carrier: 'ups' }],
    });
    for (const query of ['', '?order=1001', `?token=${TOKEN}`, '?cwtrk_token=short', '?order=1001&cwtrk_sig=short']) {
      await expect(resolveShopTrackingLink(`${PAGE}${query}`, { fetcher }), query).resolves.toMatchObject({ status: 'unresolved', reason: 'unsupported' });
    }
    expect(requests).toEqual([]);
  });

  it('says why an order names no parcel, a page without its domain never as not found', async () => {
    const reason = async (answers: [string, () => Response][], url = `https://failing-shop.myshopify.com/apps/parcelpanel?order=1001&token=${TOKEN}`) =>
      ((await resolveShopTrackingLink(url, { fetcher: recording(answers).fetcher })) as { reason?: string }).reason;
    const other = `https://other-failing-shop.example/apps/parcelpanel?order=1001&token=${TOKEN}`;
    expect(await reason([['https://other-failing-shop.example/', () => new Response('<html>Just a moment...</html>')]], other)).toBe('unsupported');
    expect(await reason([['https://other-failing-shop.example/', status(403)]], other)).toBe('refused');
    expect(await reason([[API, status(404)]])).toBe('not_found');
    expect(await reason([[API, status(429)]])).toBe('rate_limited');
    expect(await reason([[API, () => new Response('<html></html>')]])).toBe('unavailable');
    expect(await reason([[API, json({ code: 500, msg: 'error' })]])).toBe('unavailable');
    expect(await reason([[API, json(reply())]])).toBe('not_found');
    const waiting = await resolveShopTrackingLink(`https://failing-shop.myshopify.com/apps/parcelpanel?order=1001&token=${TOKEN}`,
      { fetcher: recording([[API, json(reply(shipment('', 1100)))]]).fetcher });
    expect(waiting).toMatchObject({ status: 'unresolved', reason: 'no_tracking_yet', order: { number: '#1001', stage: 'preparing' } });
  });

  it('reads the stage the page shows, a shop\'s own status as none', () => {
    const stages = (...codes: number[]) => (parcelPanelReplyParcels(reply(...codes.map((code, index) => shipment(`SYNTH100000${index}`, code)))) as { stage?: string }[])
      .map(({ stage }) => stage);
    expect(stages(1001, 1100, 1, 8)).toEqual(['ordered', 'preparing', 'preparing', 'preparing']);
    expect(stages(2, 5, 6, 7, 9)).toEqual(Array(5).fill('shipped'));
    expect(stages(3, 4, 1002, 1004)).toEqual(['out_for_delivery', 'delivered', undefined, undefined]);
    expect(parcelPanelReplyParcels(reply({ track_number: UPS }))).toEqual([{ trackingNumber: UPS, carrier: 'ups', confidence: 'high' }]);
    expect(parcelPanelReplyOrder(reply(shipment(UPS, 4), shipment(DHL, 3)))).toMatchObject({ stage: 'out_for_delivery' });
    expect(parcelPanelReplyOrder(null)).toBeUndefined();
    expect(parcelPanelReplyParcels(null)).toBe('unavailable');
  });
});
