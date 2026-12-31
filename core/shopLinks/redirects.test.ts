import { describe, expect, it, vi } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { parseTrackingInput } from '../detection/parse.js';
import { carriedLink, resolveShopTrackingLink, shopTrackingLink } from './index.js';

// Made-up addresses in each mailing tool's documented shape; the numbers are the shop link tests' synthetic ones.
const DHL = '00340000000000000001';
const UPS = '1Z999AA10123456784';
const HERMES = 'H1234567890123456';
const CHRONOPOST = 'XU999999987FR';
const EMARSYS = 'https://link.shop.example/u/nrd.php?p=Zm9vYmFy_1_2_3_4';
const BRANDED = 'https://links.notifications.shop.example/ss/c/u001.abcDEF/4bc/xyz/h0/def';
const SENDGRID = 'https://u1234567.ct.sendgrid.net/ls/click?upn=u001.abcdef-2BGHI';
const REDIRECTS = [
  EMARSYS, BRANDED, SENDGRID,
  'https://shop.us1.list-manage.com/track/click?u=0a1b2c&id=3d4e5f&e=6a7b8c',
  'https://trk.klclick.com/ls/click?upn=u001.abc', 'https://ctrk.klclick3.com/l/01ABC',
  'https://click.e.shop.example/?qs=0a1b2c3d4e', 'https://cl.s7.exct.net/?qs=0a1b2c3d4e',
  'https://shop.example/_t/c/v3/0a1b2c3d4e',
  'https://shopx.e.attentivemail.com/e/c/eyJlbWFpbCI6IngifQ',
];
const ORDER_LINK = 'https://hm.delivery-status.com/pl/?orderNo=9900000000001&s=0000aaaa1111bbbb2222cccc3333dddd';

interface Asked { url: string; init: RequestInit | undefined }

/** A fetch that answers each address it knows by its prefix and records what was asked, and how. */
function recording(answers: Record<string, () => Response>) {
  const asked: Asked[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, init });
    const key = Object.keys(answers).find((prefix) => url.startsWith(prefix));
    if (!key) throw new Error(`unexpected request ${url}`);
    return answers[key]!();
  }) as typeof fetch;
  return { asked, urls: () => asked.map(({ url }) => url), fetcher };
}
const to = (location: string, status = 302) => () => new Response(null, { status, headers: { Location: location } });
const page = (status = 200) => () => new Response('<html></html>', { status, headers: { 'Content-Type': 'text/html' } });

describe('mailing tools\' click redirects', () => {
  it('takes a mailing tool\'s redirect only with words that read like tracking', () => {
    for (const link of REDIRECTS) {
      expect(shopTrackingLink(link, 'Track your parcel'), link).toEqual({ platform: 'redirect', url: link });
      // Without its words a redirect is no shop link: every link of such an email goes through it.
      expect(shopTrackingLink(link), link).toBeUndefined();
    }
    for (const words of ['Sendung verfolgen', 'Zur Sendungsverfolgung', 'Suivre mon colis', 'Suivi de livraison', 'Where is my order?',
      'Rastrear pedido', 'Traccia la spedizione', 'Volg je pakket', 'Śledź przesyłkę', 'Lieferstatus ansehen', 'TRACK ORDER']) {
      expect(shopTrackingLink(EMARSYS, words), words).toMatchObject({ platform: 'redirect' });
    }
    for (const words of ['', 'Unsubscribe', 'Abmelden', 'Se désinscrire', 'Manage preferences', 'Track your order · Unsubscribe',
      'Suivez-nous sur Instagram', 'Volg ons', 'Envío gratis', 'Spedizione gratuita', 'Shop tracksuits', 'Voir la collection', 'Shop now']) {
      expect(shopTrackingLink(EMARSYS, words), words).toBeUndefined();
    }
    // An address that says it unsubscribes, or one that is no mailing tool's redirect, is never taken.
    for (const link of ['https://shop.us1.list-manage.com/unsubscribe?u=0a1b2c&id=3d4e5f', 'https://link.shop.example/u/nrd.php?p=x&unsubscribe=1',
      'https://www.shop.example/account/orders/1001', 'https://click.e.shop.example/?other=1']) {
      expect(shopTrackingLink(link, 'Track your parcel'), link).toBeUndefined();
    }
  });

  it('follows the redirects to a carrier\'s link without loading it, and names its parcel', async () => {
    const hermes = `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${HERMES}`;
    const { asked, urls, fetcher } = recording({ [EMARSYS]: to(hermes) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: EMARSYS }, { fetcher })).resolves.toEqual({
      platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: HERMES, carrier: 'hermes-de', confidence: 'high' }],
    });
    expect(urls()).toEqual([EMARSYS]);
    expect(asked[0]!.init).toMatchObject({ redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(asked[0]!.init?.method ?? 'GET').toBe('GET');
  });

  it('follows a branded address to the tool\'s own and hands a shop platform\'s link to its resolver', async () => {
    const { urls, fetcher } = recording({
      [BRANDED]: to(SENDGRID, 301),
      [SENDGRID]: to(`${ORDER_LINK}&u=1613380`),
      'https://api.parcellab.com/': () => new Response(JSON.stringify({ header: [{ tracking_number: UPS, courier: { name: 'ups' } }] }), { status: 200 }),
    });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: BRANDED }, { fetcher })).resolves.toEqual({
      platform: 'parcellab', shop: 'hm', status: 'resolved', parcels: [{ trackingNumber: UPS, carrier: 'ups', confidence: 'high', courierCode: 'ups' }],
      order: { number: '9900000000001' },
    });
    // The shop's page itself is not loaded: the link names the account, and only parcelLab's API is asked.
    expect(urls().map((url) => new URL(url).host)).toEqual(['links.notifications.shop.example', 'u1234567.ct.sendgrid.net', 'api.parcellab.com']);
  });

  it('names the parcel of a carrier\'s other tracking pages a redirect ends on', async () => {
    const usps = '9400100000000000000017';
    const pages: [string, string, string][] = [
      // USPS's notification links, `TrackConfirmAction_input?origTrackNum=` and the older `qtc_tLabels1`.
      [`https://tools.usps.com/go/TrackConfirmAction_input?origTrackNum=${usps}&lid=0a1b2c`, usps, 'usps'],
      [`https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=${usps}`, usps, 'usps'],
      [`https://www.royalmail.com/track-your-item#/tracking-results/ZZ123456785GB`, 'ZZ123456785GB', 'royal-mail'],
      // A page of the carrier's own site no link rule reads names a number only that carrier issues.
      [`https://www.ups.com/mobile/track?trackingNumber=${UPS}`, UPS, 'ups'],
    ];
    for (const [destination, trackingNumber, carrier] of pages) {
      const { fetcher } = recording({ [BRANDED]: to(destination) });
      await expect(resolveShopTrackingLink({ platform: 'redirect', url: BRANDED }, { fetcher }), destination).resolves.toEqual({
        platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber, carrier, confidence: 'high' }],
      });
    }
    // Another carrier's number, or a number on a page no carrier owns, names no parcel.
    for (const destination of [`https://www.ups.com/track?loc=en_US&ref=${usps}`, `https://www.shop.example/orders?n=${UPS}`]) {
      const { fetcher } = recording({ [BRANDED]: to(destination) });
      await expect(resolveShopTrackingLink({ platform: 'redirect', url: BRANDED }, { fetcher }), destination).resolves.toMatchObject({ reason: 'unsupported' });
    }
  });

  it('follows Attentive\'s click link to the Manhattan Active Omni page it opens, and reads that page with no further request', async () => {
    const ATTENTIVE = 'https://shopx.e.attentivemail.com/e/c/eyJlbWFpbCI6IngifQ';
    const ONTRAC = '1LSQZX0123QZXA7';
    const destination = `https://shopx.omni.manh.com/selfservice/ui/app/tracking?orderId=100000001&trackingId=${ONTRAC}&carrierCode=ONTRAC&orgId=XX-US`;
    expect(shopTrackingLink(ATTENTIVE, 'TRACK YOUR SHIPMENT')).toEqual({ platform: 'redirect', url: ATTENTIVE });
    expect(shopTrackingLink('https://shopx.e.attentivemail.com/e/c/', 'TRACK YOUR SHIPMENT')).toBeUndefined();
    const { urls, fetcher } = recording({ [ATTENTIVE]: to(destination, 303) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: ATTENTIVE }, { fetcher })).resolves.toEqual({
      platform: 'manhattan', status: 'resolved', parcels: [{ trackingNumber: ONTRAC, carrier: 'ontrac', confidence: 'high', courierCode: 'ontrac' }],
    });
    expect(urls()).toEqual([ATTENTIVE]);
  });

  it('reads the address Amazon SES writes into its link with no request', async () => {
    const dhl = `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${DHL}`;
    const ses = `https://0a1b2c.r.eu-west-1.awstrack.me/L0/${encodeURIComponent(dhl)}/1/0102018c-0a1b/0a1b2c=345`;
    expect(shopTrackingLink(ses, 'Sendung verfolgen')).toEqual({ platform: 'redirect', url: ses });
    const { urls, fetcher } = recording({});
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: ses }, { fetcher })).resolves.toMatchObject({
      platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: DHL, carrier: 'dhl' }],
    });
    expect(urls()).toEqual([]);
  });

  it('reads the address a `/lnk/` link writes in base64 with no request', async () => {
    const number = 'JVGL01234567890123456789';
    const page = `https://my.dhlecommerce.nl/go-track-trace?role=consumer-receive&src=dhl-notification&tc=${number}&utm_medium=email`;
    const lnk = `https://secure.dhlecommerce.nl/lnk/AUkAAAbcDEF/1/ox7LabcDEF/${btoa(page).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    expect(shopTrackingLink(lnk, 'Volg je pakket')).toEqual({ platform: 'redirect', url: lnk });
    const { urls, fetcher } = recording({});
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: lnk }, { fetcher })).resolves.toMatchObject({
      platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: number, carrier: 'dhl-ecommerce-nl' }],
    });
    expect(urls()).toEqual([]);
    // A last segment that is no address is no link of this kind.
    expect(shopTrackingLink('https://secure.dhlecommerce.nl/lnk/AUkAAAbcDEF/1/ox7LabcDEF/abcDEF', 'Volg je pakket')).toBeUndefined();
  });

  it("reads the shop's page Omnisend's click link writes in base64, on any host, with no request", async () => {
    const id = '0a1b2c3d4e5f0a1b2c3d4e5f';
    const page = `https://shop.example/apps/parcelpanel?nums=${UPS}`;
    const click = (address: string, fifth = id, host = 'mail.shop.example') => `https://${host}/ae/c/${`${id}/`.repeat(4)}${fifth}/${btoa(address)}?sig=${'0f'.repeat(32)}`;
    const uuid = '0a1b2c3d-4e5f-4a1b-8c3d-4e5f0a1b2c3d';
    expect(btoa(page)).toMatch(/=$/);
    for (const link of [click(page), click(page, uuid), click(page).replace(/=+\?/, '%3D?'), click(page).replace(/=*\?.*/, '')]) {
      expect(carriedLink(link), link).toBe(page);
      expect(shopTrackingLink(link, 'Track'), link).toMatchObject({ platform: 'parcelpanel' });
      const { urls, fetcher } = recording({});
      await expect(resolveShopTrackingLink({ platform: 'redirect', url: link }, { fetcher }), link).resolves.toMatchObject({ status: 'resolved', parcels: [{ trackingNumber: UPS, carrier: 'ups' }] });
      expect(urls()).toEqual([]);
    }
    // An address whose base64 holds a `/`, as one third of the shops' pages with a query does, in either alphabet.
    const slashed = `https://shops.example/apps/parcelpanel?nums=${UPS}`;
    expect(btoa(slashed)).toContain('/');
    for (const link of [click(slashed), click(slashed).replace(btoa(slashed), btoa(slashed).replace(/\//g, '%2F')), click(slashed).replace(btoa(slashed), btoa(slashed).replace(/\//g, '_'))]) {
      expect(carriedLink(link), link).toBe(slashed);
    }
    // Every link of the email has this shape: the shop's own pages are no parcel's.
    expect(shopTrackingLink(click('https://shop.example/collections/new'), 'Shop now')).toBeUndefined();
    // Fewer ids, another path or a last segment that is no address is no such link.
    for (const other of [click(page).replace(`${id}/`, ''), click(page).replace('/ae/c/', '/ae/d/'), click(page, 'shop'), click('mailto:a@shop.example')]) {
      expect(carriedLink(other), other).toBeUndefined();
    }
  });

  it('hands back the address a link writes into itself, two levels in, with no words and no request', () => {
    const base64 = (text: string) => btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const dhl = `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${DHL}`;
    const ses = (address: string) => `https://0a1b2c.r.eu-west-1.awstrack.me/L0/${encodeURIComponent(address)}/1/0102018c-0a1b/0a1b2c=345`;
    const page = 'https://my.dhlecommerce.nl/go-track-trace?role=consumer-receive&src=dhl-notification&tc=JVGL01234567890123456789';
    const lnk = `https://secure.dhlecommerce.nl/lnk/AUkAAAbcDEF/1/ox7LabcDEF/${base64(page)}`;
    const counter = `https://parcel-api.versand-status.de/click/0a1b2c3d/forward?to=${base64(JSON.stringify({ url: `https://www.ups.com/track?tracknum=${UPS}` }))}&sig=00ff00ff`;
    expect(carriedLink(ses(dhl))).toBe(dhl);
    expect(carriedLink(lnk)).toBe(page);
    expect(carriedLink(`${lnk}.`)).toBe(page);
    expect(carriedLink(counter)).toBe(`https://www.ups.com/track?tracknum=${UPS}`);
    // A mailing tool's link may carry another that carries the page; a third level is left as the second gives it.
    expect(carriedLink(ses(lnk))).toBe(page);
    expect(carriedLink(ses(ses(lnk)))).toBe(lnk);
    // A link that carries nothing, a redirect read only by following it, or no link at all, gives nothing.
    for (const link of [dhl, page, EMARSYS, SENDGRID, 'https://secure.dhlecommerce.nl/lnk/AUkAAAbcDEF/1/ox7LabcDEF/abcDEF', `https://0a1b2c.r.eu-west-1.awstrack.me/L0/${encodeURIComponent('mailto:a@shop.example')}/1/x`, 'not a link']) {
      expect(carriedLink(link), link).toBeUndefined();
    }
  });

  it('reads the parcel code an Airmee short link writes, with no request, and nothing from a code that is not one', async () => {
    // Made-up codes in the tracker's own encoding: four URL-safe base64 characters for the code in hexadecimal, four
    // for the recipient's phone hash, which is dropped. `Chss` is 0A1B2C, `AAEv` 00012F, `q83v` ABCDEF, `____` FFFFFF.
    const named = new RegExp(CARRIER_DEFINITIONS.airmee.namedOnlyRules?.[0]?.pattern ?? '^$');
    for (const [link, code] of [['https://airm.ee/ChssPU5f', '0A1B2C'], ['http://AIRM.EE/AAEvn459/', '00012F'], ['https://airm.ee/Chss-_00?utm_source=sms', '0A1B2C']] as const) {
      const page = `https://tracking.airmee.com/#/track/${code}`;
      expect(carriedLink(link), link).toBe(page);
      expect(named.test(code), code).toBe(true);
      expect(parseTrackingInput(page)).toMatchObject({ trackingNumber: code, carrier: 'airmee', source: 'link' });
      expect(carriedLink(`https://0a1b2c.r.eu-west-1.awstrack.me/L0/${encodeURIComponent(link)}/1/0102018c-0a1b/0a1b2c=345`)).toBe(page);
      // Worded like tracking, it is a link that carries its page: resolved with no request.
      const fetcher = recording({});
      await expect(resolveShopTrackingLink(shopTrackingLink(link, 'Track your delivery')!, { fetcher: fetcher.fetcher }))
        .resolves.toEqual({ platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: code, carrier: 'airmee', confidence: 'high' }] });
      expect(fetcher.urls()).toEqual([]);
      expect(shopTrackingLink(link)).toBeUndefined();
    }
    // A code with no digit, a code of another length or alphabet, another host or a longer path is no short link of
    // Airmee's: it gives nothing, is no redirect worded or not, and is never requested.
    for (const link of ['https://airm.ee/q83vPU5f', 'https://airm.ee/____PU5f', 'https://airm.ee/ChssPU5', 'https://airm.ee/ChssPU5f0',
      'https://airm.ee/Chss+U5f', 'https://airm.ee/Chss%2FU5f', 'https://airm.ee/ChssPU5f/more', 'https://airm.ee/', 'https://www.airm.ee/ChssPU5f',
      'https://airm.ee.example/ChssPU5f', 'https://xairm.ee/ChssPU5f', 'https://shop.example/airm.ee/ChssPU5f']) {
      expect(carriedLink(link), link).toBeUndefined();
      expect(shopTrackingLink(link, 'Track your delivery'), link).toBeUndefined();
      await expect(resolveShopTrackingLink(link, { fetcher: recording({}).fetcher }), link).resolves.toEqual({ status: 'unresolved', reason: 'unsupported' });
    }
  });

  it('says why a redirect names no parcel, and never loads a page that is no carrier\'s or platform\'s', async () => {
    const outcome = async (answer: () => Response) =>
      resolveShopTrackingLink({ platform: 'redirect', url: EMARSYS }, { fetcher: recording({ [EMARSYS]: answer }).fetcher });
    // A shop's own order page, or a carrier's page with no number, is left unloaded.
    const shopPage = recording({ [EMARSYS]: to('https://www.shop.example/account/orders/1001?key=abc') });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: EMARSYS }, { fetcher: shopPage.fetcher }))
      .resolves.toEqual({ platform: 'redirect', status: 'unresolved', reason: 'unsupported' });
    expect(shopPage.urls()).toEqual([EMARSYS]);
    await expect(outcome(to('https://www.myhermes.de/empfangen/sendungsverfolgung/'))).resolves.toMatchObject({ reason: 'unsupported' });
    await expect(outcome(to('mailto:service@shop.example'))).resolves.toMatchObject({ reason: 'unsupported' });
    await expect(outcome(page())).resolves.toMatchObject({ reason: 'unsupported' });
    await expect(outcome(page(404))).resolves.toMatchObject({ reason: 'not_found' });
    await expect(outcome(page(403))).resolves.toMatchObject({ reason: 'refused' });
    await expect(outcome(page(429))).resolves.toMatchObject({ reason: 'rate_limited' });
    await expect(outcome(page(503))).resolves.toMatchObject({ reason: 'unavailable' });
    await expect(outcome(() => { throw new TypeError('fetch failed'); })).resolves.toMatchObject({ reason: 'unavailable' });
    // A browser's fetch hides the destination.
    const opaque = () => ({ status: 0, type: 'opaqueredirect', ok: false, headers: new Headers(), body: null }) as unknown as Response;
    await expect(outcome(opaque)).resolves.toMatchObject({ reason: 'unsupported' });
    // A redirect that goes on redirecting stops after a few requests.
    const loop = recording({ [EMARSYS]: to(EMARSYS) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: EMARSYS }, { fetcher: loop.fetcher })).resolves.toMatchObject({ reason: 'unsupported' });
    expect(loop.urls()).toHaveLength(4);
  });

  it('stops at a redirect that reads like unsubscribing or managing mail, without requesting it', async () => {
    const SALESFORCE = 'https://click.e.shop.example/?qs=0a1b2c3d4e';
    expect(shopTrackingLink(SALESFORCE, 'Track your parcel')).toEqual({ platform: 'redirect', url: SALESFORCE });
    for (const hop of ['https://view.s7.exct.net/subscription_center.aspx?qs=5f6a7b8c9d', 'https://click.e.shop.example/profile_center.aspx?qs=5f6a7b8c9d',
      'https://link.shop.example/u/nrd.php?p=x&unsubscribe=1', `https://a.eu-west-1.awstrack.me/L0/${encodeURIComponent('https://www.shop.example/email/unsubscribe?id=1')}/1/x`]) {
      const { urls, fetcher } = recording({ [SALESFORCE]: to(hop), [hop]: to(`https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${HERMES}`) });
      await expect(resolveShopTrackingLink({ platform: 'redirect', url: SALESFORCE }, { fetcher }), hop)
        .resolves.toEqual({ platform: 'redirect', status: 'unresolved', reason: 'unsupported' });
      expect(urls(), hop).toEqual([SALESFORCE]);
    }
    // The first link's own address is read the same way, as the words were.
    expect(shopTrackingLink('https://click.e.shop.example/profile_center.aspx?qs=0a1b2c3d4e', 'Track your parcel')).toBeUndefined();
  });
});

describe("SparkPost's click links and Budbee's short links", () => {
  // The click link of a Narvar email button, in the shape of github.com/mwstowe/foff-milter's Duluth Trading email,
  // with made-up values: it redirects to the tracking page, whose token names the numbers.
  const CLICK = 'https://cta.narvar.com/f/a/AbCdEfGhIjKlMnOpQrStUv~~/AAG0DBA~/RgRnQuhNP0QkaHR0cHM6';
  const UPS_NUMBER = '1Z999AA10123456784';
  const token = (payload: object) => ['{"alg":"HS256"}', JSON.stringify(payload), 'sig'].map((part) => btoa(part).replace(/=+$/, '')).join('.');

  it('takes the link only with its words, and follows it to the page that names the parcel', async () => {
    expect(shopTrackingLink(CLICK)).toBeUndefined();
    expect(shopTrackingLink(CLICK, 'Track Package')).toEqual({ platform: 'redirect', url: CLICK });
    const page = `https://tracking.narvar.com/acme/tracking/ups?t=${token({ order_number: 'WEB1001', tracking_numbers: UPS_NUMBER })}&src=email`;
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { Location: page } }));
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: CLICK }, { fetcher })).resolves.toEqual({
      platform: 'narvar', shop: 'acme', status: 'resolved', parcels: [{ trackingNumber: UPS_NUMBER, carrier: 'ups', confidence: 'high', courierCode: 'ups' }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('takes the same path on a shop\'s own host, by its three tokens', () => {
    const path = '/f/a/AbCdEfGhIjKlMnOpQrStUv~~/AAG0DBA~/RgRnQuhNP0QkaHR0cHM6';
    for (const click of [`https://links.shop.example${path}`, `https://links.shop.example${path.replaceAll('~', '%7E')}`]) {
      expect(shopTrackingLink(click), click).toBeUndefined();
      expect(shopTrackingLink(click, 'Spåra ditt paket'), click).toEqual({ platform: 'redirect', url: click });
      expect(shopTrackingLink(click, 'Unsubscribe'), click).toBeUndefined();
    }
    for (const other of ['/f/a/', '/f/a/track', '/f/a/AbCdEf~~/AAG0DBA~/RgRnQuhN', '/f/a/AbCdEfGhIjKlMnOpQrStUv/AAG0DBA/RgRnQuhN',
      '/f/a/AbCdEfGhIjKlMnOpQrStUv~~/AAG0DBA~/', `/en${path}`]) {
      expect(shopTrackingLink(`https://links.shop.example${other}`, 'Track your parcel'), other).toBeUndefined();
    }
  });

  it('asks for the short link a click redirect hands over to without the query the shop added', async () => {
    const click = 'https://links.shop.example/f/a/AbCdEfGhIjKlMnOpQrStUv~~/AAG0DBA~/RgRnQuhNP0QkaHR0cHM6';
    const short = 'https://budbee.com/s/aB3dE6F';
    const opened = 'https://tracking.budbee.com/AB1CD2EF3?auth=SYNTHETIC-CODE';
    const { urls, fetcher } = recording({ [click]: to(`${short}?lid=1&utm_source=shop&utm_medium=email`), [short]: to(`${opened}&utm_source=shop`) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: click }, { fetcher })).resolves.toEqual({
      platform: 'redirect', status: 'resolved',
      parcels: [{ trackingNumber: 'AB1CD2EF3', carrier: 'budbee', confidence: 'high', trackingUrl: `${opened}&utm_source=shop` }],
    });
    expect(urls()).toEqual([click, short]);
    expect(shopTrackingLink(`${short}?utm_source=shop`)).toEqual({ platform: 'redirect', url: short });
    for (const other of ['https://budbee.com/', 'https://budbee.com/s/', 'https://budbee.com/s/a/b', 'https://budbee.com/customer-service/',
      'https://budbee.com.example/s/aB3dE6F']) {
      expect(shopTrackingLink(other), other).toBeUndefined();
    }
  });

  it('follows Budbee\'s short link, words or not, to the link that opens the parcel', async () => {
    const short = 'https://bdb.ee/aB3dE6';
    for (const written of [short, 'http://bdb.ee/aB3dE6', `${short}?utm_source=sms`]) {
      expect(shopTrackingLink(written), written).toEqual({ platform: 'redirect', url: short });
    }
    for (const other of ['https://bdb.ee/', 'https://bdb.ee/a/b', 'https://notbdb.ee/aB3dE6', 'https://bdb.ee.example/aB3dE6']) {
      expect(shopTrackingLink(other), other).toBeUndefined();
    }
    const opened = 'https://track.budbee.com/9900000000017?authCode=SYNTHETIC-CODE';
    const { urls, fetcher } = recording({ [short]: to(opened) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: short }, { fetcher })).resolves.toEqual({
      platform: 'redirect', status: 'resolved',
      parcels: [{ trackingNumber: '9900000000017', carrier: 'budbee', confidence: 'high', trackingUrl: opened }],
    });
    expect(urls()).toEqual([short]);
    // One that names no parcel stays unresolved, with the reason.
    const outcome = (answer: () => Response) => resolveShopTrackingLink({ platform: 'redirect', url: short }, { fetcher: recording({ [short]: answer }).fetcher });
    await expect(outcome(to('https://budbee.com/'))).resolves.toEqual({ platform: 'redirect', status: 'unresolved', reason: 'unsupported' });
    await expect(outcome(page())).resolves.toMatchObject({ reason: 'unsupported' });
    await expect(outcome(page(404))).resolves.toMatchObject({ reason: 'not_found' });
  });

  it('follows the delivery link of Zara\'s emails, words or not, to the carrier\'s page', async () => {
    const link = `https://www.zara.com/integration/1/tracking/${'AbCdEfGh1jKlMn0p'.repeat(4)}`;
    for (const written of [link, `${link}?utm_source=mail`]) {
      expect(shopTrackingLink(written, 'Livraison'), written).toEqual({ platform: 'redirect', url: link });
      expect(shopTrackingLink(written), written).toEqual({ platform: 'redirect', url: link });
    }
    for (const other of ['https://www.zara.com/fr/fr/user/order/99999999999', 'https://www.zara.com/integration/1/tracking/', 'https://www.zara.com/integration/1/tracking/help',
      `${link}/return`, link.replace('www.zara.com', 'www.zara.com.example')]) {
      expect(shopTrackingLink(other, 'Livraison'), other).toBeUndefined();
    }
    const opened = `https://www.chronopost.fr/expedier/inputLTNumbersNoJahia.do?lang=fr_FR&listeNumeros=${CHRONOPOST}`;
    const { urls, fetcher } = recording({ [link]: to(opened) });
    await expect(resolveShopTrackingLink({ platform: 'redirect', url: link }, { fetcher })).resolves.toMatchObject({
      platform: 'redirect', status: 'resolved', parcels: [{ trackingNumber: CHRONOPOST, carrier: 'chronopost', confidence: 'high' }],
    });
    expect(urls()).toEqual([link]);
  });
});
