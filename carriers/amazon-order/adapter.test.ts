import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { amazonShareToken, validateAmazonShareUrl } from '../../core/catalog/urls.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient, type TrawlScrapeResponse } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { universalPlan } from '../../providers/plan.js';
import { adapter, RECHECK_PAUSE_MS, UNAVAILABLE_PAUSE_MS } from './adapter.js';
import { parseAmazonOrder } from './parser.js';
import { amazonDeliveryDay, amazonPromiseDays } from './promise.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
// Saturday 19 December 2026 at noon in London.
const READ_AT = Date.parse('2026-12-19T12:00:00Z');
// A fixture is read with the token of the link it was archived under.
const parse = (name: string, store: string, readAt = READ_AT) => {
  const html = fixture(name);
  return parseAmazonOrder(html, /shareToken=([0-9a-f-]{36})/.exec(html)![1]!, store, readAt);
};
const numberOf = (token: string) => token.replace(/-/g, '').toUpperCase();
const canonical = (store: string, token: string) =>
  `https://www.amazon.${store}/progress-tracker/package/share/?unauthenticated=1&vt=SHARED_PACKAGE_TRACKING&shareToken=${token}`;
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
// Amazon's answer to plain requests from a server's address: no form, nothing to solve.
const sorry = () => new Response('<!-- To discuss automated access to Amazon data please contact api-services-support@amazon.com. --><h2>Sorry!</h2>', { status: 503 });

// Public samples: each fixture is an archived shared page, trimmed to what the parser reads.
const UK = 'e9e3e310-44d7-4f1b-80b9-d10b8fe0a887';
const FR = 'e253332d-7088-43ae-8056-02fbbba45691';
const SYNTHETIC = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';

describe('Amazon order tracking links', () => {
  it("binds the Share tracking link to its token and stores Amazon's own address for it", () => {
    const number = numberOf(SYNTHETIC);
    const shared = `https://www.amazon.co.uk/progress-tracker/package/share/?ref=ppx_pt2_mob_ap_st_rcpt&shareToken=${SYNTHETIC}&vt=SHARED_PACKAGE_TRACKING`;
    expect(amazonShareToken(number)).toBe(SYNTHETIC);
    expect(validateAmazonShareUrl(shared, number)).toBe(canonical('co.uk', SYNTHETIC));
    expect(validateAmazonShareUrl(shared.replace('www.', '').replace(SYNTHETIC, SYNTHETIC.toUpperCase()), number)).toBe(canonical('co.uk', SYNTHETIC));
    expect(normalizeCarrierInputs('amazon-order', number, shared, '')).toMatchObject({ trackingUrl: canonical('co.uk', SYNTHETIC) });
    // The link is kept as pasted; its inputs are normalized when the parcel is saved.
    expect(parseTrackingInput(shared)).toMatchObject({ trackingNumber: SYNTHETIC, carrier: 'amazon-order', trackingUrl: shared });
    expect(normalizeCarrierInputs('amazon-order', SYNTHETIC, shared, '')).toMatchObject({ trackingUrl: canonical('co.uk', SYNTHETIC) });
    expect(parseTrackingInput(shared.replace('amazon.co.uk', 'amazon.co.jp'))).toMatchObject({ carrier: 'amazon-order' });
    for (const invalid of [shared.replace('https:', 'http:'), shared.replace('amazon.co.uk', 'amazon.example'),
      shared.replace('www.amazon.co.uk', 'user@www.amazon.co.uk'), shared.replace('www.amazon.co.uk', 'www.amazon.co.uk:8443'),
      shared.replace('/progress-tracker/package/share/', '/gp/your-account/order-history'), shared.replace(SYNTHETIC, 'not-a-token'),
      `${shared}&shareToken=${SYNTHETIC}`, shared.replace(SYNTHETIC, UK), 'amazon.co.uk']) {
      expect(() => validateAmazonShareUrl(invalid, number), invalid).toThrow(TypeError);
    }
  });

  it("keeps a gift's link a gift's, which the buyer shares with the gift's recipient", () => {
    const gift = `https://www.amazon.de/progress-tracker/package/share/?unauthenticated=1&giftView=1&vt=SHARED_GIFT_TRACKING&ref=ppx_pt2_mob_ap_st_rcpt&shareToken=${SYNTHETIC}`;
    const giftView = `https://www.amazon.de/progress-tracker/package/share/?unauthenticated=1&giftView=1&vt=SHARED_GIFT_TRACKING&shareToken=${SYNTHETIC}`;
    expect(validateAmazonShareUrl(gift, numberOf(SYNTHETIC))).toBe(giftView);
    expect(validateAmazonShareUrl(gift.replace('&vt=SHARED_GIFT_TRACKING', ''), numberOf(SYNTHETIC))).toBe(giftView);
    expect(parseTrackingInput(gift)).toMatchObject({ trackingNumber: SYNTHETIC, carrier: 'amazon-order', trackingUrl: gift });
  });

  it('asks no universal provider about a link token', () => {
    expect(universalPlan({ carriers: ['amazon-order'], trackingNumber: numberOf(SYNTHETIC), enablePostalNinja: true }).sources).toEqual([]);
    // Nor about the token alone, as an integration may pass it on: only a carrier named for the number is asked.
    expect(universalPlan({ trackingNumber: numberOf(SYNTHETIC) }).sources).toEqual([]);
    expect(universalPlan({ carriers: ['fedex'], trackingNumber: numberOf(SYNTHETIC) }).sources.length).toBeGreaterThan(0);
  });
});

describe('Amazon shared tracking pages', () => {
  it('reads the status and names the third-party carrier, which the page gives without its number', () => {
    expect(parse('colis-prive-in-transit', 'fr')).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Livraison prévue demain', provider_code: 'IN_TRANSIT', summary_only: true, last_update: null,
      expected_delivery: '2026-12-20', delivery_carrier: 'colis-prive', events: [],
    });
    expect(parse('usps-delivered', 'com')).toMatchObject({
      current_stage: 'delivered', provider_code: 'DELIVERED', delivery_carrier: 'usps',
    });
    expect(parse('lost', 'es')).toMatchObject({
      status: 'exception', current_stage: 'exception', provider_code: 'LOST',
      last_status_text: 'Delivery date currently unavailable', delivery_carrier: 'correos-express',
    });
  });

  it("reads a seller's carrier, never the seller, and names no carrier for Amazon's own delivery or a name it does not know", () => {
    const seller = parse('seller-yunexpress', 'ca');
    expect(seller).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arriving 4 September - 9 September', delivery_carrier: 'yunexpress' });
    const amazon = parse('delivered-by-amazon', 'co.uk');
    expect(amazon).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered 31 October' });
    expect(amazon).not.toHaveProperty('delivery_carrier');
    const named = (name: string, store: string) => parseAmazonOrder(fixture('ctt-es').replace('CTT ES', name), /shareToken=([0-9a-f-]{36})/.exec(fixture('ctt-es'))![1]!, store, READ_AT);
    expect(named('CTT ES', 'es')).toMatchObject({ delivery_carrier: 'ctt-express' });
    expect(named('Example Courier', 'es')).not.toHaveProperty('delivery_carrier');
    // Amazon's South African page names the wrong Aramex.
    expect(named('Aramex Australia', 'co.za')).toMatchObject({ delivery_carrier: 'fastway-za' });
    expect(named('Aramex Australia', 'com.au')).toMatchObject({ delivery_carrier: 'aramex-au' });
  });

  it("lets an exception override the status, and the milestone stand in when Amazon has no news", () => {
    expect(parse('refused', 'co.jp')).toMatchObject({
      status: 'exception', current_stage: 'exception', provider_code: 'REFUSED_BY_CUSTOMER', last_status_text: 'Cancelled',
    });
    expect(parse('no-information', 'com')).toMatchObject({
      current_stage: 'in_transit', provider_code: 'NO_INFORMATION_AVAILABLE', last_status_text: 'Now arriving tomorrow',
    });
  });

  it("reads the stage from the exception on a page without a milestone, and gives none when Amazon can't follow the parcel", () => {
    const token = /shareToken=([0-9a-f-]{36})/.exec(fixture('lost'))![1]!;
    const read = (status: string, exception: string, line: string) => parseAmazonOrder(fixture('lost')
      .replace('"shortStatus":"IN_TRANSIT"', `"shortStatus":"${status}"`).replace('"exceptionStateIdentifier":"LOST"', `"exceptionStateIdentifier":"${exception}"`)
      .replace('"promiseMessage":"Delivery date currently unavailable"', `"promiseMessage":"${line}"`), token, 'es', READ_AT);
    const undeliverable = read('UNDELIVERABLE', 'UNDELIVERABLE', 'Undeliverable');
    expect(undeliverable).toMatchObject({ status: 'exception', current_stage: 'exception', provider_code: 'UNDELIVERABLE', last_status_text: 'Undeliverable' });
    expect(undeliverable).not.toHaveProperty('expected_delivery');
    expect(read('UNDELIVERABLE', 'REFUSED_BY_CUSTOMER', 'Cancelled')).toMatchObject({ current_stage: 'exception', provider_code: 'REFUSED_BY_CUSTOMER' });
    expect(read('NO_INFORMATION_AVAILABLE', 'SHIPPING_DELAY', 'Delayed, not yet shipped'))
      .toMatchObject({ current_stage: 'registered', provider_code: 'SHIPPING_DELAY', expected_delivery_withdrawn: true });
    expect(read('NO_INFORMATION_AVAILABLE', 'LATE_LOST_INELIGIBLE', 'On the way, but running late'))
      .toMatchObject({ current_stage: 'in_transit', provider_code: 'LATE_LOST_INELIGIBLE', expected_delivery_withdrawn: true });
    // Beside a status that says where the parcel is, late is no step.
    for (const [status, exception, stage] of [['OUT_FOR_DELIVERY', 'LATE_LOST_INELIGIBLE', 'out_for_delivery'], ['AVAILABLE_FOR_PICKUP', 'LATE_LOST_INELIGIBLE', 'ready_for_pickup'],
      ['DELIVERED', 'LATE_LOST_INELIGIBLE', 'delivered'], ['IN_TRANSIT', 'SHIPPING_DELAY', 'in_transit'], ['IN_TRANSIT', 'LOST', 'exception']] as const) {
      expect(read(status, exception, 'Running late'), `${status} ${exception}`).toMatchObject({ current_stage: stage, provider_code: exception });
    }
    for (const [status, exception, line] of [['UNTRACKABLE', 'UNTRACKABLE_POST_PROMISED_DELIVERY_DATE', 'Was expected 9 December'],
      ['NO_INFORMATION_AVAILABLE', 'EDD_IN_THE_PAST_PRE_FRD', 'Estimated to arrive by 9 December']] as const) {
      const unknown = read(status, exception, line);
      expect(unknown, exception).toMatchObject({ status: 'unknown', provider_code: exception, last_status_text: line });
      expect(unknown, exception).not.toHaveProperty('current_stage');
      expect(statusMapAnswer({ carrier: 'amazon-order', providerCode: exception, description: line }), exception).toMatchObject({ kind: 'intentional_gap' });
    }
  });

  it('reads a parcel waiting at a pickup point as ready for pickup, though its progress bar and promise line say delivered', () => {
    const read = (status: string, line: string) => parseAmazonOrder(fixture('delivered-by-amazon')
      .replace('"shortStatus":"DELIVERED"', `"shortStatus":"${status}"`).replace('"promiseMessage":"Delivered 31 October"', `"promiseMessage":"${line}"`), UK, 'co.uk', READ_AT);
    const waiting = read('AVAILABLE_FOR_PICKUP', 'Delivered 31 October');
    expect(waiting).toMatchObject({
      status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: 'Ready for pickup', provider_code: 'AVAILABLE_FOR_PICKUP', summary_only: true,
    });
    expect(waiting).not.toHaveProperty('expected_delivery');
    expect(read('PICKED_UP', 'Collected on 31 October')).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Collected on 31 October', provider_code: 'PICKED_UP',
    });
  });

  it('reads the promise line into the delivery day, counted on the page’s own clock and in its language', () => {
    // Half past midnight in Paris is still the 19th in UTC: tomorrow is the 21st.
    expect(parse('colis-prive-in-transit', 'fr', Date.parse('2026-12-19T23:30:00Z'))).toMatchObject({ expected_delivery: '2026-12-21' });
    expect(parse('ctt-es', 'es')).toMatchObject({ expected_delivery: '2026-12-19' });
    expect(parse('no-information', 'com')).toMatchObject({ expected_delivery: '2026-12-20' });
    // A page without its language is read in English: a gift's "Arriving Monday" on a Saturday.
    expect(parse('gift-in-transit', 'de')).toMatchObject({ expected_delivery: '2026-12-21' });
    // A window: both ends, and its first day once it is under way.
    expect(parse('seller-yunexpress', 'ca', Date.parse('2026-09-01T16:00:00Z')))
      .toMatchObject({ expected_delivery_from: '2026-09-04', expected_delivery: '2026-09-09' });
    expect(parse('seller-yunexpress', 'ca', Date.parse('2026-09-06T16:00:00Z')))
      .toMatchObject({ expected_delivery_from: '2026-09-04', expected_delivery: '2026-09-09' });
  });

  it('gives no day for a window already past, a delivered, refused or returned parcel, and withdraws it when Amazon does', () => {
    for (const [name, store] of [['seller-yunexpress', 'ca'], ['usps-delivered', 'com'], ['delivered-by-amazon', 'co.uk'], ['refused', 'co.jp']] as const) {
      expect(parse(name, store), name).not.toHaveProperty('expected_delivery');
      expect(parse(name, store), name).not.toHaveProperty('expected_delivery_withdrawn');
    }
    // "Delivery date currently unavailable": Amazon apologises for the late parcel and gives no day.
    const lost = parse('lost', 'es');
    expect(lost).toMatchObject({ expected_delivery_withdrawn: true });
    expect(lost).not.toHaveProperty('expected_delivery');
  });

  it('gives the new day of a passed estimate, and withdraws the old one when the line names none still to come', () => {
    const read = (line: string, exception = 'EDD_IN_THE_PAST_PRE_FRD') => parseAmazonOrder(fixture('delivered-by-amazon')
      .replace('"shortStatus":"DELIVERED"', '"shortStatus":"IN_TRANSIT"').replace('"promiseMessage":"Delivered 31 October"', `"promiseMessage":"${line}"`)
      .replace(/"exceptionStateIdentifier":"[^"]*"/, `"exceptionStateIdentifier":"${exception}"`), UK, 'co.uk', READ_AT);
    const moved = read('Estimated to arrive by 28 December');
    expect(moved).toMatchObject({ current_stage: 'in_transit', provider_code: 'EDD_IN_THE_PAST_PRE_FRD', expected_delivery: '2026-12-28' });
    expect(moved).not.toHaveProperty('expected_delivery_withdrawn');
    for (const [line, exception] of [['Estimated to arrive by 12 December'], ['Running late'], ['Estimated to arrive by 28 December', 'LOST']] as const) {
      const late = read(line, exception);
      expect(late, line).toMatchObject({ provider_code: exception ?? 'EDD_IN_THE_PAST_PRE_FRD', expected_delivery_withdrawn: true });
      expect(late, line).not.toHaveProperty('expected_delivery');
    }
  });

  it('reads today, tomorrow, a weekday, a day and month and a range in the languages of the share page', () => {
    // Saturday 19 December 2026, mid-morning in Europe.
    const read = (line: string, locale: string, zone = 'Europe/Paris', at = Date.parse('2026-12-19T10:00:00Z')) =>
      amazonPromiseDays(line, locale, zone, at).window;
    expect(read('Arriving today', 'en-US', 'America/Los_Angeles', Date.parse('2026-12-20T05:00:00Z'))).toEqual({ expected_delivery: '2026-12-19' });
    expect(read('Arriving tomorrow by 10 PM', 'en-GB', 'Europe/London')).toEqual({ expected_delivery: '2026-12-20' });
    expect(read('Arriving December 23', 'en-US', 'America/New_York')).toEqual({ expected_delivery: '2026-12-23' });
    expect(read('Arriving Dec 22 - Dec 24', 'en-US', 'America/New_York')).toEqual({ expected_delivery_from: '2026-12-22', expected_delivery: '2026-12-24' });
    expect(read('Arriving Dec 22-24', 'en-US', 'America/New_York')).toEqual({ expected_delivery_from: '2026-12-22', expected_delivery: '2026-12-24' });
    expect(read('Livraison prévue après-demain', 'fr-FR')).toEqual({ expected_delivery: '2026-12-21' });
    expect(read('Arrivée lundi', 'fr-FR')).toEqual({ expected_delivery: '2026-12-21' });
    expect(read('Livraison prévue le 23 déc.', 'fr-FR')).toEqual({ expected_delivery: '2026-12-23' });
    expect(read('Llega el lunes', 'es-ES', 'Europe/Madrid')).toEqual({ expected_delivery: '2026-12-21' });
    expect(read('Llega 22 - 24 de diciembre', 'es-ES', 'Europe/Madrid')).toEqual({ expected_delivery_from: '2026-12-22', expected_delivery: '2026-12-24' });
    expect(read('Lieferung Montag, 21. Dezember', 'de-DE', 'Europe/Berlin')).toEqual({ expected_delivery: '2026-12-21' });
    expect(read('Arriva domani', 'it-IT', 'Europe/Rome')).toEqual({ expected_delivery: '2026-12-20' });
    expect(read('Bezorging overmorgen', 'nl-NL', 'Europe/Amsterdam')).toEqual({ expected_delivery: '2026-12-21' });
    expect(read('Dostawa 23 grudnia', 'pl-PL', 'Europe/Warsaw')).toEqual({ expected_delivery: '2026-12-23' });
    expect(read('Leverans i morgon', 'sv-SE', 'Europe/Stockholm')).toEqual({ expected_delivery: '2026-12-20' });
    expect(read('Chega 23 de dezembro', 'pt-BR', 'America/Sao_Paulo')).toEqual({ expected_delivery: '2026-12-23' });
    expect(read('12月23日にお届け予定', 'ja-JP', 'Asia/Tokyo')).toEqual({ expected_delivery: '2026-12-23' });
    expect(read('明日お届け予定', 'ja-JP', 'Asia/Tokyo')).toEqual({ expected_delivery: '2026-12-20' });
    // A day and month without a year is the nearest one: across New Year forward, and back into the past.
    expect(read('Arriving 3 January', 'en-GB', 'Europe/London', Date.parse('2026-12-30T12:00:00Z'))).toEqual({ expected_delivery: '2027-01-03' });
    expect(read('Arriving 30 December', 'en-GB', 'Europe/London', Date.parse('2027-01-02T12:00:00Z'))).toBeNull();
  });

  it('gives no day for a line that names none, a past one, a weekday that disagrees with its date or one that names today', () => {
    const read = (line: string, locale = 'en-US') => amazonPromiseDays(line, locale, 'Europe/London', Date.parse('2026-12-19T12:00:00Z'));
    expect(read('Running late')).toEqual({ found: false, window: null });
    expect(read('Was expected December 18')).toEqual({ found: true, window: null });
    expect(read('Arriving yesterday')).toEqual({ found: true, window: null });
    expect(read('Lieferung Montag, 22. Dezember', 'de-DE')).toEqual({ found: true, window: null });
    expect(read('Arriving Saturday')).toEqual({ found: true, window: null });
    expect(read('Arriving 30 June')).toEqual({ found: true, window: null });
    expect(read('Arriving December 21, December 23 or December 26')).toEqual({ found: true, window: null });
    // Weekdays written out of order run across a weekend that the line does not settle.
    expect(read('Arriving Monday - Sunday')).toEqual({ found: true, window: null });
  });

  it("gives a delivered parcel its line's day on the page's clock, and no time", () => {
    const at = Date.parse('2026-12-20T02:00:00Z');
    // Two in the morning in UTC is still the 19th in New York.
    expect(parse('usps-delivered', 'com', at)).toMatchObject({
      last_status_text: 'Delivered today', last_update: null, last_update_local: '2026-12-19', timezone: 'America/New_York', summary_only: true, events: [],
    });
    expect(parse('delivered-by-amazon', 'co.uk')).toMatchObject({ last_update: null, last_update_local: '2026-10-31', timezone: 'Europe/London' });
    // Read across New Year, and long after: the day a link that old would name is another year's.
    expect(parse('delivered-by-amazon', 'co.uk', Date.parse('2027-01-20T12:00:00Z'))).toMatchObject({ last_update_local: '2026-10-31' });
    expect(parse('delivered-by-amazon', 'co.uk', Date.parse('2026-10-30T12:00:00Z'))).not.toHaveProperty('last_update_local');
    for (const [name, store] of [['refused', 'co.jp'], ['lost', 'es'], ['ctt-es', 'es']] as const) expect(parse(name, store), name).not.toHaveProperty('last_update_local');
    const read = (status: string, exception: string) => parseAmazonOrder(fixture('delivered-by-amazon').replace('"shortStatus":"DELIVERED"', `"shortStatus":"${status}"`)
      .replace('"exceptionStateIdentifier":"NOT_APPLICABLE"', `"exceptionStateIdentifier":"${exception}"`), UK, 'co.uk', READ_AT);
    expect(read('PICKED_UP', 'NOT_APPLICABLE')).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-10-31' });
    // The line of a parcel still waiting at its pickup point, and of one Amazon only supposes delivered, is no delivery's.
    expect(read('AVAILABLE_FOR_PICKUP', 'NOT_APPLICABLE')).not.toHaveProperty('last_update_local');
    expect(read('DELIVERED', 'UNTRACKABLE_STILL_EXPECTED_DELIVERED')).not.toHaveProperty('last_update_local');
  });

  it('reads the day of a delivery in the languages of the share page, in the year nearest the read', () => {
    const read = (line: string, locale: string, at = '2026-12-19T12:00:00Z') => amazonDeliveryDay(line, locale, 'Europe/London', Date.parse(at)).day;
    for (const [line, locale] of [['Delivered 9 December', 'en-GB'], ['Delivered December 9', 'en-US'], ['Collected on 9 December', 'en-GB'],
      ['Zugestellt: 9. Dezember', 'de-DE'], ['Livré : 9 décembre', 'fr-FR'], ['Entregado el 9 de diciembre', 'es-ES'], ['Recogido el 9 de diciembre', 'es-ES'],
      ['Consegnato 9 dicembre', 'it-IT'], ['Ritirato 9 dicembre', 'it-IT'], ['Bezorgd op 9 december', 'nl-NL'], ['Entregue 9 de dezembro', 'pt-BR'],
      ['Dostarczono 9 grudnia', 'pl-PL'], ['Levererades 9 december', 'sv-SE'], ['9 Aralık tarihinde teslim edildi', 'tr-TR'], ['12月9日に配達済み', 'ja-JP'],
      ['Delivered Wednesday, 9 December', 'en-GB']] as const) expect(read(line, locale), line).toBe('2026-12-09');
    for (const [line, locale] of [['Delivered today', 'en-US'], ['Picked up today', 'en-US'], ['Heute zugestellt', 'de-DE'], ["Livré aujourd'hui", 'fr-FR'],
      ['Retiré aujourd’hui', 'fr-FR'], ['Entregado hoy', 'es-ES'], ['Consegnato oggi', 'it-IT'], ['Vandaag bezorgd', 'nl-NL'], ['Entregue hoje', 'pt-BR'],
    ] as const) expect(read(line, locale), line).toBe('2026-12-19');
    expect(read('Delivered yesterday', 'en-GB')).toBe('2026-12-18');
    expect(read('Delivered 28 December', 'en-GB', '2027-01-04T12:00:00Z')).toBe('2026-12-28');
    expect(read('Delivered yesterday', 'en-GB', '2027-01-01T12:00:00Z')).toBe('2026-12-31');
    expect(read('Delivered 2 January', 'en-GB', '2027-01-04T12:00:00Z')).toBe('2027-01-02');
  });

  it('gives a delivery no day from a line without one, one still to come, several, a weekday alone or one that disagrees', () => {
    const read = (line: string) => amazonDeliveryDay(line, 'en-GB', 'Europe/London', Date.parse('2026-12-19T12:00:00Z'));
    expect(read('Delivered')).toEqual({ found: false, day: null });
    for (const line of ['Delivered 20 December', 'Delivered tomorrow', 'Delivered 9 December, 10 December', 'Delivered 9 - 10 December', 'Delivered Monday',
      'Delivered Monday, 9 December', 'Delivered 30 June', 'Delivered 31 February']) expect(read(line), line).toEqual({ found: true, day: null });
  });

  it("reads a gift's page as a parcel's", () => {
    expect(parse('gift-in-transit', 'de')).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', provider_code: 'IN_TRANSIT', last_status_text: 'Arriving Monday', summary_only: true,
    });
  });

  it('confirms the page was opened with the same token', () => {
    expect(() => parseAmazonOrder(fixture('colis-prive-in-transit'), SYNTHETIC, 'fr')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAmazonOrder(fixture('colis-prive-in-transit').replace('SHARED_PACKAGE_TRACKING"}', 'ORDER_DETAILS"}'), FR, 'fr'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAmazonOrder('<html><body>Your Orders</body></html>', FR, 'fr')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Amazon order adapter', () => {
  const number = numberOf(FR);
  const link = `https://www.amazon.fr/progress-tracker/package/share/?shareToken=${FR}&vt=SHARED_PACKAGE_TRACKING`;

  it("opens Amazon's address for the link and returns the page's status", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(fixture('colis-prive-in-transit')));
    await expect(createTracker({ fetcher, env: {}, providers: [] }).track({ number, carrier: 'amazon-order', trackingUrl: link }))
      .resolves.toMatchObject({ carrier: 'amazon-order', source: 'amazon-order', result: { current_stage: 'in_transit', delivery_carrier: 'colis-prive' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]![0])).toBe(canonical('fr', FR));
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
  });

  it('keeps a refused link, a robot check and upstream failures apart, without the token in any error', async () => {
    const signIn = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { Location: '/gp/css/order-history/' } }));
    const refused: unknown = await carrier(signIn).track({ number, trackingUrl: link }).catch(value => value);
    expect(refused).toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    expect(signIn).toHaveBeenCalledTimes(1);
    // Too little time for the pause after a robot check: it is the answer.
    const captcha = vi.fn<typeof fetch>(async () => new Response('<form action="/errors/validateCaptcha"></form>', { status: 503 }));
    await expect(carrier(captcha).track({ number, trackingUrl: link }, { budgetMs: 5_000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(captcha).toHaveBeenCalledTimes(1);
    const failed = vi.fn<typeof fetch>(async () => { throw new Error(link); });
    const network: unknown = await carrier(failed).track({ number, trackingUrl: link }).catch(value => value);
    expect(network).toMatchObject({ kind: 'transport' });
    const gateway = vi.fn<typeof fetch>(async () => new Response('gateway error', { status: 502 }));
    const upstream: unknown = await carrier(gateway).track({ number, trackingUrl: link }).catch(value => value);
    for (const error of [refused, network, upstream]) {
      expect(JSON.stringify(error)).not.toContain(FR);
      expect(String((error as Error).cause ?? '')).not.toContain(FR);
    }
    expect(() => carrier(signIn).track({ number })).toThrow(expect.objectContaining({ kind: 'input_required' }));
    expect(() => carrier(signIn).track({ number, trackingUrl: link.replace(FR, SYNTHETIC) })).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it("reads the page in the browser service's browser after Amazon's robot check", async () => {
    const page = (html: string, extra: Partial<TrawlScrapeResponse> = {}): TrawlScrapeResponse => ({ url: canonical('fr', FR), html, cookies: [],
      userAgent: null, tier: 3, statusCode: 200, capturedResponses: [], raw: {}, ...extra });
    const browsing = (answer: TrawlScrapeResponse) => {
      const trawl = new TrawlClient('https://trawl.invalid');
      const scrape = vi.spyOn(trawl, 'scrape').mockResolvedValue(answer);
      const fetcher = vi.fn<typeof fetch>(async () => sorry());
      const tracker = adapter({ fetcher, env: {}, trawl, browserExecutablePath: null, recorder: NOOP_RECORDER });
      return { scrape, fetcher, lookup: async () => {
        const answer = tracker.track({ number, trackingUrl: link }, { budgetMs: 60_000 }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(RECHECK_PAUSE_MS);
        return answer;
      } };
    };
    vi.useFakeTimers();
    try {
      const read = browsing(page(fixture('colis-prive-in-transit')));
      await expect(read.lookup()).resolves.toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'colis-prive' });
      expect(read.fetcher).toHaveBeenCalledTimes(1);
      expect(read.scrape).toHaveBeenCalledWith(expect.objectContaining({ url: canonical('fr', FR), skipHttp: true, maxTier: 3 }),
        expect.objectContaining({ requireSolved: false, allowHttpStatuses: [403, 404, 503] }));
      // A page the browser ended on elsewhere is the sign-in of an unknown or expired link, which is not asked again.
      const signIn = browsing(page('<html>Sign-In</html>', { url: 'https://www.amazon.fr/ap/signin?openid.return_to=progress-tracker' }));
      await expect(signIn.lookup()).resolves.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
      expect(signIn.fetcher).toHaveBeenCalledTimes(1);
      // Or the robot check, after which the plain request is asked once more.
      const robot = browsing(page('<html></html>', { raw: { effectiveUrl: 'https://www.amazon.fr/errors/validateCaptcha' } }));
      await expect(robot.lookup()).resolves.toMatchObject({ kind: 'challenge' });
      expect(robot.fetcher).toHaveBeenCalledTimes(2);
      const refused = browsing(page('<!-- api-services-support@amazon.com -->', { statusCode: 503 }));
      const error = await refused.lookup();
      expect(error).toMatchObject({ kind: 'challenge' });
      expect(JSON.stringify(error)).not.toContain(FR);
    } finally { vi.useRealTimers(); }
  });

  it("asks once more ten seconds after Amazon's robot check, which answers a run of requests from one address", async () => {
    vi.useFakeTimers();
    try {
      const lookup = async (fetcher: typeof fetch) => {
        const answer = carrier(fetcher).track({ number, trackingUrl: link }, { budgetMs: 20_000 }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(RECHECK_PAUSE_MS);
        return answer;
      };
      const robot = () => new Response('<form action="/errors/validateCaptcha"></form>', { status: 503 });
      const cleared = vi.fn<typeof fetch>().mockResolvedValueOnce(robot()).mockResolvedValueOnce(new Response(fixture('colis-prive-in-transit')));
      await expect(lookup(cleared)).resolves.toMatchObject({ current_stage: 'in_transit' });
      expect(cleared).toHaveBeenCalledTimes(2);
      const blocked = vi.fn<typeof fetch>(async () => robot());
      await expect(lookup(blocked)).resolves.toMatchObject({ kind: 'challenge' });
      expect(blocked).toHaveBeenCalledTimes(2);
      const waf = vi.fn<typeof fetch>(async () => new Response('<script>window.awsWafCookieDomainList = [];</script>', { status: 202 }));
      await expect(lookup(waf)).resolves.toMatchObject({ kind: 'challenge' });
      expect(waf).toHaveBeenCalledTimes(2);
      // An unknown or expired link is not asked again.
      const signIn = vi.fn<typeof fetch>(async () => new Response(null, { status: 302, headers: { Location: '/gp/css/order-history/' } }));
      await expect(lookup(signIn)).resolves.toMatchObject({ kind: 'indeterminate' });
      expect(signIn).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('asks once more two seconds after a bare 503 from the tracking page, without the browser', async () => {
    vi.useFakeTimers();
    try {
      const trawl = new TrawlClient('https://trawl.invalid');
      const scrape = vi.spyOn(trawl, 'scrape');
      const lookup = async (fetcher: typeof fetch, budgetMs = 20_000) => {
        const tracker = adapter({ fetcher, env: {}, trawl, browserExecutablePath: null, recorder: NOOP_RECORDER });
        const answer = tracker.track({ number, trackingUrl: link }, { budgetMs }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(UNAVAILABLE_PAUSE_MS);
        return answer;
      };
      const unavailable = () => new Response('<html><body>Service Unavailable</body></html>', { status: 503 });
      const recovered = vi.fn<typeof fetch>().mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(new Response(fixture('colis-prive-in-transit')));
      await expect(lookup(recovered)).resolves.toMatchObject({ current_stage: 'in_transit' });
      expect(recovered).toHaveBeenCalledTimes(2);
      // One more try only: a second 503 is the answer.
      const down = vi.fn<typeof fetch>(async () => unavailable());
      const error = await lookup(down);
      expect(error).toMatchObject({ name: 'UpstreamHttpError', status: 503 });
      expect(JSON.stringify(error)).not.toContain(FR);
      expect(down).toHaveBeenCalledTimes(2);
      // Too little time left for the pause and a request: the 503 stands.
      const late = vi.fn<typeof fetch>(async () => unavailable());
      await expect(lookup(late, 4_000)).resolves.toMatchObject({ status: 503 });
      expect(late).toHaveBeenCalledTimes(1);
      expect(scrape).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
