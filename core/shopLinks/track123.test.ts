import { describe, expect, it } from 'vitest';
import { resolveShopTrackingLink, shopTrackingLink } from './index.js';
import { track123ReplyOrder, track123ReplyParcels } from './track123.js';

// Synthetic: shops, order numbers and buyers in the shapes Track123's page writes into its address. The shop is this file's own: a shop's domain is read once per process, for every platform.
const PAGE = 'https://www.track123-shop.example/apps/track123';
const BUYER = btoa('buyer~@example.com');
const UPS = '1Z999AA10123456784';
const DHL = '00340000000000000001';

interface Request { url: string; method: string; headers: Record<string, string>; body?: string }

function recording(answers: [prefix: string, answer: (request: Request) => Response][]) {
  const requests: Request[] = [];
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const request = { url: String(input), method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined };
    requests.push(request);
    const answer = answers.find(([prefix]) => request.url.startsWith(prefix));
    if (!answer) throw new Error(`unexpected request ${request.url}`);
    return answer[1](request);
  }) as typeof fetch;
  return { requests, fetcher };
}

const status = (code: number) => () => new Response(null, { status: code });
const json = (body: unknown, code = 200) => () => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
/** A Shopify shop's page, which names its myshopify domain. */
const page = (domain: string) => () => new Response(
  `<html><head><script>var Shopify = Shopify || {};\nShopify.shop = "${domain}";\nShopify.locale = "en";</script></head><body><div id="track123"></div></body></html>`,
  { status: 200, headers: { 'Content-Type': 'text/html' } },
);
const QUERY = 'https://shp.track123.com/shopify/api/order/anonymous-query';

describe('Track123 tracking pages', () => {
  it('knows a shop\'s Track123 page, under a language or not', () => {
    expect(shopTrackingLink(`${PAGE}?nums=${UPS}`)).toEqual({ platform: 'track123', shop: 'track123-shop.example', url: `${PAGE}?nums=${UPS}` });
    expect(shopTrackingLink('https://example-shop.myshopify.com/en-de/apps/track123?order=1001')).toMatchObject({ platform: 'track123', shop: 'example-shop' });
    expect(shopTrackingLink('https://www.track123-shop.example/pages/track123?order=1001')).toBeUndefined();
  });

  it('reads a page\'s numbers with no request', async () => {
    const { requests, fetcher } = recording([]);
    await expect(resolveShopTrackingLink(`${PAGE}?nums=${UPS},${DHL}`, { fetcher })).resolves.toEqual({
      platform: 'track123', shop: 'track123-shop.example', status: 'resolved',
      parcels: [{ trackingNumber: UPS, carrier: 'ups', confidence: 'high' }, expect.objectContaining({ trackingNumber: DHL })],
    });
    expect(requests).toHaveLength(0);
  });

  it('asks an order as the page does, with the shop\'s domain its page names, once', async () => {
    const link = `${PAGE}?order=%231001&id=${BUYER}`;
    const { requests, fetcher } = recording([
      [PAGE, page('example-shop.myshopify.com')],
      [QUERY, json({
        no_query_data: false,
        order_packages: [
          { tracking_number: UPS, courier: { courier_name_e_n: 'Other', query_link: 'https://www.ups.com/track?tracknum=#{trackingNo}' } },
          { tracking_number: DHL, courier: { courier_name_e_n: 'DHL Paket' } },
          { tracking_number: '', courier: null },
        ],
      })],
    ]);
    await expect(resolveShopTrackingLink(link, { fetcher })).resolves.toEqual({
      platform: 'track123', shop: 'track123-shop.example', status: 'resolved',
      parcels: [{ trackingNumber: UPS, carrier: 'ups', confidence: 'high' }, { trackingNumber: DHL, carrier: 'dhl', confidence: 'high' }],
      order: { number: '#1001' },
    });
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([`GET ${PAGE}`, `POST ${QUERY}`]);
    // The buyer's email, its base64's `+` kept as the page's script reads it.
    expect(JSON.parse(requests[1]!.body!)).toEqual({
      source_type: 1, locale: 'en', store_domain: 'example-shop.myshopify.com', select_type: 1, email: 'buyer~@example.com', order_or_number: '#1001',
    });
    await resolveShopTrackingLink(`${PAGE}?order=1002`, { fetcher });
    expect(requests.slice(2).map((request) => `${request.method} ${request.url}`)).toEqual([`POST ${QUERY}`]);
    expect(JSON.parse(requests[2]!.body!)).not.toHaveProperty('email');
  });

  it('says why an order names no parcel, a page without its domain never as not found', async () => {
    const link = 'https://failing-shop.example/apps/track123?order=1001';
    const reason = async (answers: [string, (request: Request) => Response][], url = link) =>
      ((await resolveShopTrackingLink(url, { fetcher: recording(answers).fetcher })) as { reason?: string }).reason;
    expect(await reason([['https://failing-shop.example/', () => new Response('<html>Just a moment...</html>')]])).toBe('unsupported');
    expect(await reason([['https://failing-shop.example/', status(403)]])).toBe('refused');
    const own = 'https://failing-shop.myshopify.com/apps/track123?order=1001';
    expect(await reason([[QUERY, json({ no_query_data: true })]], own)).toBe('not_found');
    expect(await reason([[QUERY, json({ no_query_data: false, order_packages: [{ tracking_number: null }] })]], own)).toBe('no_tracking_yet');
    expect(await reason([[QUERY, json({ code: 'B0001', msg: 'error' }, 500)]], own)).toBe('unavailable');
    expect(await reason([[QUERY, json({ code: 'B0001', msg: 'error' })]], own)).toBe('unavailable');
    expect(await reason([[QUERY, status(429)]], own)).toBe('rate_limited');
    expect(await reason([], 'https://failing-shop.myshopify.com/apps/track123')).toBe('unsupported');
  });

  it('reads a reply wrapped in data as one that is not', () => {
    expect(track123ReplyParcels({ code: '00000', data: { no_query_data: false, order_packages: [{ tracking_number: UPS }] } }))
      .toEqual([{ trackingNumber: UPS, carrier: 'ups', confidence: 'high' }]);
    expect(track123ReplyParcels({ code: '00000', data: { no_query_data: true } })).toBe('not_found');
    expect(track123ReplyParcels(null)).toBe('unavailable');
  });
});

describe('Track123 orders', () => {
  const pack = (number: string, status: string) => ({ tracking_number: number, courier: null, transit_display_status: status });

  it('reads each package\'s stage as the page shows it, and the order\'s from its least advanced one', () => {
    const reply = { no_query_data: false, order_name: '#1001', order_packages: [pack(UPS, 'delivered'), pack(DHL, 'out_for_delivery')] };
    expect(track123ReplyParcels(reply)).toMatchObject([{ trackingNumber: UPS, stage: 'delivered' }, { trackingNumber: DHL, stage: 'out_for_delivery' }]);
    expect(track123ReplyOrder(reply, '1001')).toEqual({ number: '#1001', stage: 'out_for_delivery' });
    // A package with no number yet holds the order back; a label alone is not shipped.
    expect(track123ReplyOrder({ ...reply, order_packages: [pack(UPS, 'in_transit'), pack('', 'order_ready')] })).toMatchObject({ stage: 'preparing' });
    expect(track123ReplyParcels({ order_packages: [pack(UPS, 'info_received')] })).toMatchObject([{ stage: 'preparing' }]);
    expect(track123ReplyOrder({ order_packages: [pack('', 'ordered')] }, '1001')).toEqual({ number: '1001', stage: 'ordered' });
    expect(track123ReplyOrder({ status: 'cancelled', order_packages: [pack('', 'ordered')] })).toEqual({ stage: 'cancelled' });
    expect(track123ReplyOrder({ no_query_data: true }, '1001')).toBeUndefined();
  });
});
