import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NotFoundError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import type { StepRecord, StepRecorder } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  LaPosteTracker,
  adapter,
  laPosteTrackingApiUrl,
  laPosteTrackingUrl,
  normalizeLaPosteTrackingNumber,
  parseLaPosteTrackingResponse,
} from './adapter.js';
import { LA_POSTE_LANGUAGES, LA_POSTE_SENTENCES, laPosteFrench, laPosteSentence } from './language.js';
import { eventStage, eventStatus, statusMap } from './status.js';

const TRACKING_NUMBER = 'AB12345678901';
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

interface LaPosteEvent {
  group: string;
  code: string;
  label: string;
  date: string;
  country: string;
  order: number;
  recipientAddress?: string;
}
interface LaPosteResponse {
  returnCode: number;
  returnMessage: string;
  shipment: {
    idShip: string;
    product: string;
    isFinal: boolean;
    estimDate: string;
    timeline: Array<{ id: number; shortLabel: string; date: string; status: boolean; code: string }>;
    event: LaPosteEvent[];
  };
}

function deliveredFixture(): LaPosteResponse[] {
  return JSON.parse(
    readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
  ) as LaPosteResponse[];
}

function recordingRecorder(): { recorder: StepRecorder; steps: StepRecord[] } {
  const steps: StepRecord[] = [];
  return { steps, recorder: { step: (record) => { steps.push(record); }, lookup() {} } };
}

afterEach(() => vi.restoreAllMocks());

describe('La Poste tracking input', () => {
  it('retains structured destination and delivery-partner evidence', () => {
    const data = deliveredFixture();
    Object.assign(data[0]!.shipment, { contextData: {
      arrivalCountry: 'FI', partner: { name: 'Posti', reference: 'CW123456785FR', url: 'https://www.posti.fi/en/tracking/CW123456785FR' },
    } });
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER)).toMatchObject({
      destination_country: 'FI', delivery_carrier: 'posti', delivery_tracking_number: 'CW123456785FR',
    });
    Object.assign(data[0]!.shipment, { contextData: { arrivalCountry: 'FINLAND', partner: { name: 'GLS', reference: 'bad?reference' } } });
    const result = parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.destination_country).toBeUndefined();
  });
  it('reads the merchant, the pickup point while the parcel waits there and the delivery time', () => {
    const waiting = deliveredFixture();
    Object.assign(waiting[0]!.shipment, { isFinal: false, contextData: {
      merchantName: 'Example Shop', removalPoint: { type: 'A2P', isPickUp: true, name: 'CONSIGNE PICKUP EXEMPLE' },
    } });
    waiting[0]!.shipment.event[1] = {
      ...waiting[0]!.shipment.event[1]!, group: 'DISMAD', code: 'AG1',
      label: 'Votre Colissimo vous attend dans votre point de retrait.',
    };
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER)).toMatchObject({
      current_stage: 'ready_for_pickup', sender_name: 'Example Shop', pickup_point: 'CONSIGNE PICKUP EXEMPLE',
      expected_delivery: '2026-01-09',
    });
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER).delivered_at).toBeUndefined();

    const delivered = deliveredFixture();
    Object.assign(delivered[0]!.shipment, { isFinal: false, contextData: {
      merchantName: '', removalPoint: { type: 'LP', isPickUp: false, name: 'BUREAU EXEMPLE' },
    } });
    const result = parseLaPosteTrackingResponse(delivered, TRACKING_NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', expected_delivery: null, delivered_at: '2026-01-08T11:14:50+01:00' });
    expect(result.sender_name).toBeUndefined();
    expect(result.pickup_point).toBeUndefined();
    // The feed can repeat the locker the parcel goes to as its merchant.
    Object.assign(waiting[0]!.shipment, { contextData: {
      merchantName: 'CONSIGNE PICKUP EXEMPLE', removalPoint: { type: 'A2P', isPickUp: true, name: 'CONSIGNE PICKUP EXEMPLE' },
    } });
    const locker = parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER);
    expect(locker).toMatchObject({ pickup_point: 'CONSIGNE PICKUP EXEMPLE' });
    expect(locker.sender_name).toBeUndefined();
    Object.assign(waiting[0]!.shipment, { contextData: { merchantName: 'LA POSTE' } });
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER).sender_name).toBeUndefined();
  });
  it('counts the last day to collect from the notice at a shop or a locker, not at a post office or an unnamed point', () => {
    const lastDay = (removalPoint: unknown, shopDays = 14) => {
      const data = deliveredFixture();
      Object.assign(data[0]!.shipment, { isFinal: false, contextData: { removalPoint } });
      data[0]!.shipment.event[1] = { ...data[0]!.shipment.event[1]!, group: 'DISMAD', code: 'AG1', date: '2026-01-08T23:40:00+01:00',
        label: `Votre Colissimo vous attend dans votre point de retrait. Le délai de retrait est de 5 jours en consigne Pickup et ${shopDays} jours en relais commerçant (en jours calendaires). Pour le retirer, n'oubliez pas votre pièce d'identité originale` };
      return parseLaPosteTrackingResponse(data, TRACKING_NUMBER).pickup_deadline;
    };
    expect(lastDay({ type: 'A2P', name: 'EPICERIE EXEMPLE' })).toBe('2026-01-22');
    expect(lastDay({ type: 'A2P', name: 'EPICERIE EXEMPLE' }, 8)).toBe('2026-01-16');
    expect(lastDay({ type: 'A2P', name: 'CONSIGNE PICKUP EXEMPLE' })).toBe('2026-01-13');
    expect(lastDay({ type: 'LP', name: 'BUREAU EXEMPLE', endDepositDate: '2026-01-23T01:00:00.000' })).toBe('2026-01-23');
    expect(lastDay({ type: 'LP', name: 'BUREAU EXEMPLE' })).toBeUndefined();
    expect(lastDay({ type: 'A2P', name: '' })).toBeUndefined();
  });
  it('ignores an arrival country that only repeats the origin while scans happen elsewhere', () => {
    const data = deliveredFixture();
    Object.assign(data[0]!.shipment, { contextData: { arrivalCountry: 'US', originCountry: 'US' } });
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).destination_country).toBe('FR');
    data[0]!.shipment.event.pop();
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).destination_country).toBeUndefined();
    const domestic = deliveredFixture();
    Object.assign(domestic[0]!.shipment, { contextData: { arrivalCountry: 'FR', originCountry: 'FR' } });
    expect(parseLaPosteTrackingResponse(domestic, TRACKING_NUMBER).destination_country).toBe('FR');
    const outbound = deliveredFixture();
    Object.assign(outbound[0]!.shipment, { contextData: { arrivalCountry: 'DE', originCountry: 'FR' } });
    expect(parseLaPosteTrackingResponse(outbound, TRACKING_NUMBER).destination_country).toBe('DE');
  });
  it('gives no destination for a post’s own item still in its country that the pair names both ways', () => {
    const abroad = (number: string, country: string) => {
      const data = deliveredFixture();
      Object.assign(data[0]!.shipment, { idShip: number, contextData: { arrivalCountry: country, originCountry: country } });
      for (const event of data[0]!.shipment.event) event.country = country;
      return parseLaPosteTrackingResponse(data, number).destination_country;
    };
    // Ukraine's post's item, scanned only in Ukraine on its way out, names where it comes from.
    expect(abroad('RA999999987UA', 'UA')).toBeUndefined();
    // Another post's item there, and La Poste's own item in France, keep the pair.
    expect(abroad('RA999999987GB', 'UA')).toBe('UA');
    expect(abroad('RA999999987FR', 'FR')).toBe('FR');
  });
  it('normalizes domestic and UPU identifiers and builds official URLs', () => {
    expect(normalizeLaPosteTrackingNumber('ab 123.456-78901')).toBe(TRACKING_NUMBER);
    expect(normalizeLaPosteTrackingNumber('RA999999987FR')).toBe('RA999999987FR');
    expect(normalizeLaPosteTrackingNumber('12345678901234q')).toBe('12345678901234Q');
    expect(normalizeLaPosteTrackingNumber('87 0012 3456 7890')).toBe('87001234567890');
    expect(normalizeLaPosteTrackingNumber('87 0999 9999 99980')).toBe('870999999999980');
    expect(normalizeLaPosteTrackingNumber('88 0012 3456 7890a')).toBe('88001234567890A');
    // The barcode of Colissimo's label note, whole: the postcode and the service around the parcel number are left out.
    expect(normalizeLaPosteTrackingNumber('0010 000 119V 0000 1481 95 226 250 w')).toBe('9V00001481952');
    expect(() => normalizeLaPosteTrackingNumber('0010000119V0000148195226250A')).toThrow('supported 13-');

    const page = new URL(laPosteTrackingUrl(TRACKING_NUMBER));
    expect(page.origin).toBe('https://www.laposte.fr');
    expect(page.searchParams.get('code')).toBe(TRACKING_NUMBER);
    const api = new URL(laPosteTrackingApiUrl(TRACKING_NUMBER));
    expect(api.pathname).toBe(`/ssu/sun/back/suivi-unifie/${TRACKING_NUMBER}`);
    expect(api.searchParams.get('lang')).toBe('fr');
  });

  it('preserves a tracked-mail suffix in requests and enforces its returned identity', async () => {
    const number = '88001234567890A';
    const fixture = deliveredFixture();
    fixture[0]!.shipment.idShip = number;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture));
    await expect(new LaPosteTracker({ fetcher }).fetch('88 0012 3456 7890a'))
      .resolves.toMatchObject({ status: 'delivered' });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.pathname).toBe(`/ssu/sun/back/suivi-unifie/${number}`);
    expect(() => parseLaPosteTrackingResponse(fixture, '88001234567890B')).toThrow('different shipment');
  });

  it.each([
    [{ name: 'UPS', reference: 'LOCAL12345' }, 'ups'],
    [{ name: 'Unknown partner label', url: 'https://www.posti.fi/en/tracking#/lahetys/LOCAL12345' }, 'posti'],
    [{ name: 'Posti', url: 'https://www.post.ch/' }, undefined],
    [{ name: 'Unknown carrier', url: 'https://other-carrier.test/' }, undefined],
    [{}, undefined],
  ])('uses structured partner evidence independently of the destination: %j', (partner, expected) => {
    const data = deliveredFixture();
    Object.assign(data[0]!.shipment, { contextData: { arrivalCountry: 'FI', partner } });
    const result = parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    expect(result.delivery_carrier).toBe(expected);
    expect(result.status).toBe('delivered');
  });

  it('rejects unsupported and unsafe identifiers', () => {
    for (const value of [
      '123',
      'AB1234567890',
      'ABCDEFGHIJKLMNO',
      'AB12345678901&lang=en',
      'AB1234567890É',
      'ABCDEFGHIJKLMN1',
      '870012345678',
      '8700123456789012',
      '8700123456789A',
    ]) {
      expect(() => laPosteTrackingUrl(value)).toThrow('13-, 14- or 15-character');
    }
  });
});

describe('La Poste pickup point address', () => {
  const LOCATOR_PAGE = readFileSync(new URL('./fixtures/locator.html', import.meta.url), 'utf8');
  const removalPoint = { idPoint: '000001', type: 'LP', isPickUp: false, name: 'EXEMPLEVILLE BP', endDepositDate: '2026-01-23T01:00:00.000' };
  const feed = () => {
    const data = deliveredFixture();
    Object.assign(data[0]!.shipment, { isFinal: false, contextData: { removalPoint } });
    data[0]!.shipment.event[1] = { ...data[0]!.shipment.event[1]!, group: 'DISINS', code: 'AG1',
      label: 'Votre colis est disponible dans votre point de retrait.' };
    return data;
  };
  /** The parcel delivered after these scans, given oldest first. */
  const finished = (...scans: Array<[group: string, code: string, label: string]>) => {
    const data = feed();
    const [first, last] = [data[0]!.shipment.event[0]!, deliveredFixture()[0]!.shipment.event[1]!];
    Object.assign(data[0]!.shipment, { isFinal: true, event: [first,
      ...scans.map(([group, code, label], index) => ({ ...first, group, code, label, date: `2026-01-07T1${index + 2}:00:00+01:00`, order: first.order + index + 1 })),
      { ...last, order: first.order + scans.length + 1 }] });
    return data;
  };
  const WAIT: [string, string, string] = ['DISINS', 'AG1', 'Votre colis est disponible dans votre point de retrait.'];
  const lookup = (data: LaPosteResponse[], page?: () => Response | Promise<Response>, signal?: AbortSignal) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).startsWith('https://localiser.laposte.fr/')
      ? (page ?? (() => new Response(LOCATOR_PAGE)))()
      : Response.json(data)));
    const tracker = new LaPosteTracker({ fetcher });
    return { fetcher, tracker, result: tracker.fetch(TRACKING_NUMBER, { signal }) };
  };

  it('follows the point name with its street and town while the parcel waits there and once it was collected', async () => {
    const waiting = lookup(feed());
    const result = await waiting.result;
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup',
      pickup_point: 'EXEMPLEVILLE BP\n1 RUE EXEMPLE, CENTRE EXEMPLE\n00000 EXEMPLEVILLE' });
    expect(result.pickup_hours).toMatchObject({ time_zone: 'Europe/Paris', days: { '2027-01-04': [['09:00', '12:00'], ['14:00', '18:00']], '2027-01-10': [] } });
    expect(JSON.stringify({ ...result, pickup_hours: { ...result.pickup_hours, read_at: '' } })).not.toMatch(/PHONE|48\.1/);
    const [url, init] = waiting.fetcher.mock.calls[1]!;
    expect(url).toBe('https://localiser.laposte.fr/000001');
    expect(init).toMatchObject({ redirect: 'follow' });
    const plain = lookup(feed(), () => new Response(LOCATOR_PAGE.replace('"line2":"CENTRE EXEMPLE"', '"line2":null')));
    expect((await plain.result).pickup_point).toBe('EXEMPLEVILLE BP\n1 RUE EXEMPLE\n00000 EXEMPLEVILLE');
    const collected = await lookup(finished(WAIT)).result;
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: result.pickup_point });
    expect(collected).not.toHaveProperty('pickup_hours');
    expect(collected).not.toHaveProperty('pickup_deadline');
  });

  it.each([
    ['delivered straight to the door', 'delivered', finished()],
    ['left in the letterbox after it waited there', 'delivered', (() => {
      const data = finished(WAIT);
      data[0]!.shipment.event.at(-1)!.label = 'Votre colis est livré dans votre boite aux lettres.';
      return data;
    })()],
    ['taken out again after it waited there', 'delivered', finished(WAIT, ['DISTOU', 'MD1', 'Votre colis est en cours de livraison.'])],
    ['sent back after it waited there', 'returned', finished(WAIT, ['AARIREXP', 'RE1', "Votre colis n'a pas pu être livré, il va être retourné à l'expéditeur."],
      ['DESLREXP', 'DI2', 'Votre envoi a été distribué à son expéditeur suite à un retour.'])],
  ])('names and asks for no point on a parcel %s', async (_, stage, data) => {
    const { fetcher, result } = lookup(data);
    expect(await result).toMatchObject({ current_stage: stage });
    expect((await result).pickup_point).toBeUndefined();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('reads the page of a point again after half a day, and keeps what it knew when that fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T09:00:00Z') });
    try {
      let shut = false;
      const { fetcher, tracker, result } = lookup(feed(), () => shut ? new Response('', { status: 503 }) : new Response(LOCATOR_PAGE));
      const pages = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith('https://localiser.laposte.fr/')).length;
      expect((await result).pickup_hours).toMatchObject({ read_at: '2026-12-26T09:00:00Z', days: { '2026-12-31': [['09:00', '12:00']], '2027-01-01': [] } });
      vi.setSystemTime(new Date('2026-12-26T20:00:00Z'));
      expect((await tracker.fetch(TRACKING_NUMBER)).pickup_hours).toMatchObject({ read_at: '2026-12-26T09:00:00Z' });
      expect(pages()).toBe(1);
      vi.setSystemTime(new Date('2026-12-26T22:00:00Z'));
      expect((await tracker.fetch(TRACKING_NUMBER)).pickup_hours).toMatchObject({ read_at: '2026-12-26T22:00:00Z' });
      expect(pages()).toBe(2);
      shut = true;
      vi.setSystemTime(new Date('2026-12-28T09:00:00Z'));
      expect(await tracker.fetch(TRACKING_NUMBER)).toMatchObject({ pickup_point: 'EXEMPLEVILLE BP\n1 RUE EXEMPLE, CENTRE EXEMPLE\n00000 EXEMPLEVILLE',
        pickup_hours: { read_at: '2026-12-26T22:00:00Z' } });
      expect(pages()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remembers the address of a point, and asks again after a failure', async () => {
    const failing = lookup(feed(), () => new Response('', { status: 503 }));
    expect((await failing.result).pickup_point).toBe('EXEMPLEVILLE BP');
    failing.fetcher.mockImplementation(async (url) => (String(url).startsWith('https://localiser.laposte.fr/')
      ? new Response(LOCATOR_PAGE) : Response.json(feed())));
    for (let lookups = 0; lookups < 2; lookups += 1) {
      expect((await failing.tracker.fetch(TRACKING_NUMBER)).pickup_point).toBe('EXEMPLEVILLE BP\n1 RUE EXEMPLE, CENTRE EXEMPLE\n00000 EXEMPLEVILLE');
    }
    expect(failing.fetcher.mock.calls.filter(([url]) => String(url).startsWith('https://localiser.laposte.fr/'))).toHaveLength(2);
  });

  it.each([
    ['another point', () => new Response(LOCATOR_PAGE.replace('"id":"000001"', '"id":"000002"'))],
    ['a point without a street', () => new Response(LOCATOR_PAGE.replace('"line1":"1 RUE EXEMPLE"', '"line1":null'))],
    ['a page without a record', () => new Response('<html>PRIVATE</html>')],
    ['a malformed record', () => new Response(LOCATOR_PAGE.replace('"meta":{', '"meta":{{'))],
    ['an unknown point', () => new Response('Not found', { status: 404 })],
    ['an outage', () => { throw new TypeError('fetch failed'); }],
  ])('keeps the point name alone after %s', async (_, page) => {
    await expect(lookup(feed(), page).result).resolves.toMatchObject({ pickup_point: 'EXEMPLEVILLE BP' });
  });

  it('asks nothing for a point id it cannot put in a path', async () => {
    const data = feed();
    Object.assign(data[0]!.shipment, { contextData: { removalPoint: { idPoint: '../000001', type: 'LP', name: 'EXEMPLEVILLE BP' } } });
    const odd = lookup(data);
    expect((await odd.result).pickup_point).toBe('EXEMPLEVILLE BP');
    expect(odd.fetcher).toHaveBeenCalledOnce();
  });

  it('ends a lookup cancelled during the address request', async () => {
    const controller = new AbortController();
    const cancelled = lookup(feed(), () => {
      controller.abort(new Error('Cancelled'));
      return new Response('', { status: 503 });
    }, controller.signal);
    await expect(cancelled.result).rejects.toThrow('Cancelled');
  });
});

describe('La Poste import charges', () => {
  const amount = (value: number) => ({ label: `${value.toFixed(2).replace('.', ',')} €`, value });
  const duties = (changes: Record<string, unknown> = {}) => ({
    trackingNumber: TRACKING_NUMBER, customsPaymentEligibility: 'PAYMENT_ALLOWED', packageType: 'PPI_OS',
    deliveryAddress: { name: 'Camille Exemple', line1: 'Camille Exemple', line2: 'Bâtiment B', line3: '', line4: '1 rue des Essais',
      postalCode: '00000', city: 'EXEMPLEVILLE', countryCode: 'FR' },
    totalFees: amount(19.4), managementFees: amount(8), onlinePayment: amount(-6), customsValue: amount(80),
    customsFees: [
      { type: 'CUSTOMS_DUTY', amount: amount(3), taxes: [{ type: 'DD2', amount: amount(3) }] },
      { type: 'IMPORTATION_VAT', amount: amount(14.4), taxes: [] },
      { type: 'CLEARANCE_FEES', amount: amount(2), taxes: [] },
      { type: 'CLEARANCE_FEES_VAT', amount: amount(0.33), taxes: [] },
    ],
    ...changes,
  });
  const lookup = (context: Record<string, unknown>, page: () => Response = () => Response.json(duties()), delivered = false, customsURL?: string) => {
    const data = deliveredFixture();
    if (customsURL) Object.assign(data[0]!.shipment, { servicesManager: { customsURL } });
    Object.assign(data[0]!.shipment, { isFinal: delivered, contextData: { checkCustoms: true, customTax: 25.4, customPaid: false, ...context } });
    if (!delivered) {
      data[0]!.shipment.event[1] = { ...data[0]!.shipment.event[1]!, group: 'AARTAXDOU', code: 'DO2',
        label: 'Les formalités d’importation de votre colis sont terminées et il sera livré contre paiement de droits et taxes de douane.' };
    }
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).includes('/d21/') ? page() : Response.json(data)));
    return { fetcher, result: new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER) };
  };

  it('lists what the recipient still owes, with La Poste\'s fee at the door and online', async () => {
    const owed = lookup({});
    const result = await owed.result;
    expect(result.import_charges).toEqual({ currency: 'EUR', customs: 17.4, carrier_fee: 8, carrier_fee_online: 2, paid: false });
    expect(result).toMatchObject({ receiver_name: 'Camille Exemple', receiver_address: 'Bâtiment B, 1 rue des Essais\n00000 EXEMPLEVILLE' });
    expect(viewerText(result)).not.toMatch(/Camille|Essais|EXEMPLEVILLE/);
    // The address's country is the destination where the feed gives none, or repeats the country the parcel came from.
    expect(result.destination_country).toBe('FR');
    expect((await lookup({ originCountry: 'CN', arrivalCountry: 'CN' }).result).destination_country).toBe('FR');
    expect((await lookup({ originCountry: 'CN', arrivalCountry: 'MC' }).result).destination_country).toBe('MC');
    expect(String(owed.fetcher.mock.calls[1]![0])).toBe(`https://www.laposte.fr/d21/api/v1/customs/${TRACKING_NUMBER}?trackingNumber=${TRACKING_NUMBER}`);
    // Once the page no longer takes the payment, the fee at the door is the one left.
    const atTheDoor = lookup({}, () => Response.json(duties({ customsPaymentEligibility: 'PAYMENT_NOT_ALLOWED', onlinePayment: null, totalFees: amount(25.4) })));
    expect((await atTheDoor.result).import_charges).toEqual({ currency: 'EUR', customs: 17.4, carrier_fee: 8, paid: false });
  });

  it('links the page where they are paid, only as the feed does for this parcel and while it takes the payment', async () => {
    const link = `https://www.laposte.fr/frais-droits-douane?code=${TRACKING_NUMBER}`;
    const linked = async (url: string, page?: () => Response) => (await lookup({}, page, false, url).result).import_charges?.payment_url;
    expect(await linked(link)).toBe(link);
    expect(await linked(link, () => Response.json(duties({ customsPaymentEligibility: 'PAYMENT_NOT_ALLOWED', onlinePayment: null, totalFees: amount(25.4) })))).toBeUndefined();
    for (const other of [`https://www.laposte.fr.example.com/frais-droits-douane?code=${TRACKING_NUMBER}`, 'https://www.laposte.fr/frais-droits-douane?code=OTHER',
      `https://www.laposte.fr/outils?code=${TRACKING_NUMBER}`]) expect(await linked(other)).toBeUndefined();
  });

  it('says the charges are paid, without asking what they were made of', async () => {
    const paid = lookup({ customPaid: true });
    expect((await paid.result).import_charges).toEqual({ currency: 'EUR', paid: true });
    expect(paid.fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    ['a parcel without charges', { customTax: 0 }],
    ['a parcel La Poste gives no charges for', { customTax: undefined, customPaid: false }],
  ])('asks nothing for %s', async (_, context) => {
    const free = lookup(context);
    expect((await free.result).import_charges).toBeUndefined();
    expect(free.fetcher).toHaveBeenCalledOnce();
  });

  it('asks nothing for a delivered parcel', async () => {
    const delivered = lookup({}, undefined, true);
    expect((await delivered.result).import_charges).toBeUndefined();
    expect(delivered.fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    ['another parcel', () => Response.json(duties({ trackingNumber: '6A12345678901' }))],
    ['amounts that do not add up', () => Response.json(duties({ totalFees: amount(30), deliveryAddress: null }))],
    ['a refusal', () => Response.json({ errors: [{ message: 'x', code: 115, origin: 'x' }] }, { status: 400 })],
    ['a page', () => new Response('<html></html>')],
  ])('keeps the parcel without charges after %s', async (_, page) => {
    const result = await lookup({}, page).result;
    expect(result).toMatchObject({ current_stage: 'in_transit' });
    for (const field of ['import_charges', 'receiver_name']) expect(result).not.toHaveProperty(field);
    // The tracker's own delivery address stays.
    expect(result.receiver_address).toBe("1 rue de l'Exemple, 99999 VILLE EXEMPLE");
  });
});

describe('La Poste transient 403 recovery', () => {
  const rejection = () => new Response('<title>Temporary access refusal</title>', {
    status: 403, headers: { 'Content-Type': 'text/html' },
  });

  const incidentPage = () => new Response(
    '<title>Site indisponible - Incident en cours - La Poste</title>', { status: 403, headers: { 'Content-Type': 'text/html' } },
  );

  it('retries the incident page, which La Poste serves for single requests while the next one succeeds', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      fetcher.mock.calls.length <= 1 ? incidentPage() : Response.json(deliveredFixture())
    ));
    const { recorder, steps } = recordingRecorder();

    await expect(new LaPosteTracker({ recorder }).fetch(TRACKING_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(steps.map((step) => [step.step, step.outcome])).toEqual([['direct', 'challenge'], ['retry', 'ok']]);
  });

  it('still hands a lasting incident to the router after the bounded retries', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => incidentPage());
    await expect(new LaPosteTracker().fetch(TRACKING_NUMBER)).rejects.toMatchObject({
      status: 403, diagnostics: expect.objectContaining({ body_excerpt: expect.stringContaining('Incident en cours') }),
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it.each([1, 2, 3])('recovers after %i immediate retries recorded as the retry step', async (failures) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      fetcher.mock.calls.length <= failures ? rejection() : Response.json(deliveredFixture())
    ));
    const { recorder, steps } = recordingRecorder();

    await expect(new LaPosteTracker({ recorder }).fetch(TRACKING_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });

    expect(fetcher).toHaveBeenCalledTimes(failures + 1);
    expect(steps.map((step) => step.step))
      .toEqual(['direct', ...Array.from({ length: failures }, () => 'retry')]);
    // Every recovery carries the rejection that caused it, with its bounded
    // response diagnostics, so the host reports each 403 rather than only the last.
    for (const step of steps.slice(1)) {
      expect(step).toMatchObject({ fallbackReason: 'challenge' });
      expect(step.fallbackError).toMatchObject({
        status: 403,
        diagnostics: expect.objectContaining({ body_excerpt: expect.stringContaining('Temporary access refusal') }),
      });
    }
  });

  it('stops after four 403 responses and preserves the last response for router fallback', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => rejection());
    const { recorder, steps } = recordingRecorder();

    await expect(new LaPosteTracker({ recorder }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({
      name: 'UpstreamHttpError', status: 403,
      diagnostics: expect.objectContaining({ body_excerpt: expect.stringContaining('Temporary access refusal') }),
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(steps.map((step) => [step.step, step.outcome]))
      .toEqual([['direct', 'challenge'], ['retry', 'challenge'], ['retry', 'challenge'], ['retry', 'challenge']]);
  });

  it.each([401, 404, 429, 500, 503])('does not retry HTTP %i', async (status) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status }));
    const { recorder, steps } = recordingRecorder();

    await expect(new LaPosteTracker({ recorder }).fetch(TRACKING_NUMBER))
      .rejects.toBeInstanceOf(UpstreamHttpError);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(steps.map((step) => step.step)).toEqual(['direct']);
  });

  it('stops retrying if a 403 is followed by another failure', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(rejection())
      .mockResolvedValueOnce(new Response('', { status: 429 }));
    await expect(new LaPosteTracker().fetch(TRACKING_NUMBER)).rejects.toMatchObject({ status: 429 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not retry malformed successful responses', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('invalid json'));
    await expect(new LaPosteTracker().fetch(TRACKING_NUMBER)).rejects.toThrow('invalid tracking response');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('shares the original deadline and stops when a retry exhausts it', async () => {
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      elapsed += 600.25;
      return rejection();
    });

    await expect(new LaPosteTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ status: 403 });

    expect(fetcher).toHaveBeenCalledTimes(2);
    // Each attempt bounds twice: once for the runner's remaining budget and
    // once for the request itself, both from the same original deadline. While
    // the network retry remains, the request gets half of what is left.
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([1_000, 500, 399, 199]);
  });
});

describe('La Poste network failure recovery', () => {
  it('retries a request that hangs once, inside the original budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: 400, reply: () => Response.json(deliveredFixture()) }]);
    const { recorder, steps } = recordingRecorder();
    const lookup = new LaPosteTracker({ fetcher, recorder }).fetch(TRACKING_NUMBER);
    await vi.advanceTimersByTimeAsync(4_400);
    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    // The hung request gets four seconds, less than half of the 15-second budget; the retry answers well within the rest.
    expect(ended).toEqual([4_000, 4_400]);
    expect(steps.map((step) => [step.step, step.outcome])).toEqual([['direct', 'transport'], ['retry', 'ok']]);
  });

  it('waits for an answer that comes within four seconds', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: 3_900, reply: () => Response.json(deliveredFixture()) }]);
    const lookup = new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER);
    await vi.advanceTimersByTimeAsync(3_900);
    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    expect(ended).toEqual([3_900]);
  });

  it('gives a hung request half of a short budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: 400, reply: () => Response.json(deliveredFixture()) }]);
    const lookup = new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER, { budgetMs: 3_000 });
    await vi.advanceTimersByTimeAsync(1_900);
    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    expect(ended).toEqual([1_500, 1_900]);
  });

  it('retries a network failure once, then leaves it to the router', async () => {
    fakeBudgetClock();
    const { fetcher } = delayedFetcher([
      { afterMs: 10, failure: new TypeError('fetch failed') }, { afterMs: 10, failure: new TypeError('fetch failed') },
    ]);
    const failure = expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ name: 'UpstreamNetworkError' });
    await vi.advanceTimersByTimeAsync(20);
    await failure;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not retry a not-found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{ returnCode: 104, returnMessage: 'Unknown' }]));
    await expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('La Poste refusal of a number it does not issue', () => {
  const refusal = (returnCode: number) => Response.json({
    status: 400, response: { returnCode, returnMessage: 'Le numéro que vous avez saisi n’est pas valide.', idShip: TRACKING_NUMBER },
  }, { status: 400 });

  it.each([
    ['outside its formats', 412],
    ['with a wrong check digit', 101],
  ])('reads an HTTP 400 for a number %s as invalid input, which recognition counts as unknown', async (_, code) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => refusal(code));
    await expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'invalid_input', reason: 'wrong_number' });
    expect(fetcher).toHaveBeenCalledOnce();
    const instance = adapter({ trawl: null, browserExecutablePath: null, fetcher, recorder: recordingRecorder().recorder, env: {} });
    await expect(instance.recognize!(TRACKING_NUMBER)).resolves.toEqual({ known: false });
  });

  it.each(['UT123456785NL', 'UA123456785CN'])('reads the HTTP 400 for %s, of the U series La Poste does not track, as invalid input', async (number) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      status: 400, response: { returnCode: 400, returnMessage: 'Le numéro que vous avez saisi n’est pas valide.', idShip: number,
        technicalMessage: `Shipment build failed for idship ${number}. unable to fetch tracking data from SI` },
    }, { status: 400 }));
    await expect(new LaPosteTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input', reason: 'wrong_number' });
    expect(fetcher).toHaveBeenCalledOnce();
    const instance = adapter({ trawl: null, browserExecutablePath: null, fetcher, recorder: recordingRecorder().recorder, env: {} });
    await expect(instance.recognize!(number)).resolves.toEqual({ known: false });
  });

  it('keeps any other HTTP 400 an HTTP failure', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => refusal(400));
    await expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ status: 400, kind: 'transport' });
    await expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toBeInstanceOf(UpstreamHttpError);
    // Code 400 refuses only the U series; another international number keeps the HTTP failure.
    await expect(new LaPosteTracker({ fetcher }).fetch('RR123456785CN')).rejects.toMatchObject({ status: 400, kind: 'transport' });
    fetcher.mockImplementation(async () => refusal(500));
    await expect(new LaPosteTracker({ fetcher }).fetch('UT123456785NL')).rejects.toMatchObject({ status: 400, kind: 'transport' });
    fetcher.mockImplementation(async () => new Response('Bad Request', { status: 400 }));
    await expect(new LaPosteTracker({ fetcher }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ status: 400, kind: 'transport' });
    await expect(new LaPosteTracker({ fetcher }).fetch('UT123456785NL')).rejects.toMatchObject({ status: 400, kind: 'transport' });
  });
});

describe('La Poste response normalization', () => {
  it('sorts events, maps the official group, and excludes response PII', () => {
    const result = parseLaPosteTrackingResponse(deliveredFixture(), TRACKING_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'Colis livré au destinataire',
      last_update: '2026-01-08T11:14:50+01:00',
      expected_delivery: null,
      timezone: 'Europe/Paris',
    });
    expect(result.events).toEqual([
      {
        time: '2026-01-08T11:14:50+01:00',
        location: 'FR',
        description: 'Colis livré au destinataire',
        stage: 'delivered',
        provider_code: 'DESBAL/DI1',
      },
      {
        time: '2026-01-07T10:42:00+01:00',
        location: 'FR',
        description: 'Votre colis est en transit',
        stage: 'in_transit',
        provider_code: 'ACHNAT/TR1',
      },
    ]);
    expect(result.receiver_address).toBe("1 rue de l'Exemple, 99999 VILLE EXEMPLE");
  });

  it('returns every declared capability from a waiting and a delivered fixture', () => {
    const fixture = deliveredFixture();
    Object.assign(fixture[0]!.shipment, { isFinal: false, contextData: {
      merchantName: 'Example Shop', removalPoint: { type: 'LP', isPickUp: false, name: 'BUREAU EXEMPLE', endDepositDate: '2026-01-23T01:00:00.000' },
      partner: { name: 'Posti', reference: 'LOCAL12345' }, customTax: 15, customPaid: true,
    } });
    fixture[0]!.shipment.event[1] = { ...fixture[0]!.shipment.event[1]!, group: 'DISINS', code: 'AG1', label: 'Votre colis est disponible dans votre point de retrait.' };
    const result = parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    const delivered = parseLaPosteTrackingResponse(deliveredFixture(), TRACKING_NUMBER);

    expect(CAPABILITIES).toEqual([
      'history', 'location', 'eta', 'sender_name', 'pickup_point', 'pickup_deadline', 'delivered_at', 'provider_code',
      'delivery_partner', 'delivery_tracking_number', 'import_charges', 'receiver_name', 'receiver_address',
    ]);
    expect(result.import_charges).toEqual({ currency: 'EUR', paid: true });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.events?.some((event) => event.provider_code)).toBe(true);
    expect(result.expected_delivery).toBe('2026-01-09');
    expect(result.sender_name).toBe('Example Shop');
    expect(result).toMatchObject({ pickup_point: 'BUREAU EXEMPLE', pickup_deadline: '2026-01-23' });
    expect(result).toMatchObject({ delivery_carrier: 'posti', delivery_tracking_number: 'LOCAL12345' });
    expect(delivered.delivered_at).toBe('2026-01-08T11:14:50+01:00');
  });

  it('keeps a finished delivery over a pre-advice filed after it', () => {
    const withPreAdvice = (isFinal: boolean, lastStep: string) => {
      const fixture = deliveredFixture();
      fixture[0]!.shipment.isFinal = isFinal;
      fixture[0]!.shipment.timeline = [{ id: 5, shortLabel: 'Livré', date: '2026-01-08T11:14:50+01:00', status: true, code: lastStep }];
      fixture[0]!.shipment.event.push({
        group: 'EXPANN', code: 'DR1', label: 'Votre colis est annoncé. Il va nous être confié par l\'expéditeur',
        date: '2026-01-08T11:40:00+01:00', country: 'FR', order: 6,
      });
      return parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    };
    for (const result of [withPreAdvice(true, 'ACHNAT'), withPreAdvice(false, 'DESBAL')]) {
      expect(result).toMatchObject({
        status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-08T11:14:50+01:00',
        last_status_text: 'Colis livré au destinataire', last_update: '2026-01-08T11:40:00+01:00', expected_delivery: null,
      });
      expect(result.events?.map((event) => event.stage)).toEqual(['registered', 'delivered', 'in_transit']);
    }
    // Still open, the newest scan leads as before.
    expect(withPreAdvice(false, 'ACHNAT')).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('keeps a delivery over a platform scan filed the night after it', () => {
    const scannedLate = (lastStep: string) => {
      const fixture = deliveredFixture();
      fixture[0]!.shipment.isFinal = lastStep === 'DESLIVD';
      fixture[0]!.shipment.timeline = [{ id: 5, shortLabel: 'Livré', date: '2026-01-08T11:14:50+01:00', status: true, code: lastStep }];
      fixture[0]!.shipment.event.push({
        group: 'ACHNAT', code: 'ET1', label: 'Votre colis est en transit sur nos plateformes logistiques.',
        date: '2026-01-09T00:31:12+01:00', country: 'FR', order: 6,
      });
      return parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    };
    const result = scannedLate('DESLIVD');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-08T11:14:50+01:00',
      last_status_text: 'Colis livré au destinataire',
    });
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'none'], ['delivered', undefined], ['in_transit', undefined],
    ]);
    // La Poste's own progress bar back in transit: the parcel is under way again.
    expect(scannedLate('ACHNAT')).toMatchObject({ current_stage: 'in_transit' });
  });

  it("keeps the day of a sender's announcement La Poste dates at midnight", () => {
    const announced = (group: string, date: string) => {
      const fixture = deliveredFixture();
      fixture[0]!.shipment.isFinal = false;
      fixture[0]!.shipment.timeline = [];
      fixture[0]!.shipment.event = [{
        group, code: 'DR1', label: 'Votre Colissimo va bientôt nous être confié !', date, country: 'FR', order: 1,
      }];
      return parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    };
    const result = announced('EXPANN', '2026-01-08T00:00:00+01:00');
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: null, last_update_local: '2026-01-08' });
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-01-08', provider_code: 'EXPANN/DR1', stage: 'registered' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    // A time of day, or another group's DR1, keeps its instant.
    expect(announced('EXPANN', '2026-01-08T00:00:01+01:00').events?.[0]).toMatchObject({ time: '2026-01-08T00:00:01+01:00' });
    expect(announced('EXPANN', '2026-01-08T00:00:00+00:00').events?.[0]).toMatchObject({ time: '2026-01-08T00:00:00+00:00' });
    expect(announced('DISINS', '2026-01-08T00:00:00+01:00').events?.[0]).toMatchObject({ time: '2026-01-08T00:00:00+01:00' });
  });

  it('reads the first scan on La Poste\'s platforms as the acceptance when nothing before it moved the parcel', () => {
    const parse = (event: LaPosteEvent[]) => {
      const fixture = deliveredFixture();
      fixture[0]!.shipment.isFinal = false;
      fixture[0]!.shipment.timeline = [];
      fixture[0]!.shipment.event = event;
      return parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    };
    const announced = { group: 'EXPANN', code: 'DR1', label: 'Votre Colissimo va bientôt nous être confié !', date: '2026-01-08T15:34:18+01:00', country: 'FR', order: 1 };
    const platform = { group: 'ACHNAT', code: 'ET1', label: 'Votre colis est en transit sur nos plateformes logistiques.', date: '2026-01-09T17:02:23+01:00', country: 'FR', order: 2 };
    const again = { ...platform, date: '2026-01-09T20:54:27+01:00', order: 3 };
    const first = parse([platform, announced]);
    expect(first).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(parse([again, platform, announced]).events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    // The same scan listed twice at one instant, once for a parcel and once for a Colissimo, is one scan, the first listed: the acceptance.
    const twin = { ...platform, label: 'Votre Colissimo est en transit sur nos plateformes logistiques.', order: 3 };
    const read = (events: LaPosteEvent[]) => parse(events).events?.map((event) => [event.stage, event.description]);
    expect(read([again, twin, platform, announced])).toEqual([['in_transit', platform.label], ['accepted', twin.label], ['registered', announced.label]]);
    expect(read([again, platform, twin, announced])).toEqual([['in_transit', platform.label], ['accepted', platform.label], ['registered', announced.label]]);
    // At another instant, the other wording is a scan of its own.
    expect(parse([{ ...twin, date: '2026-01-09T18:00:00+01:00' }, platform, announced]).events).toHaveLength(3);
    // After La Poste took the parcel in charge, the platform scan is a step on the way.
    const taken = { group: 'EDRDEP', code: 'PC1', label: 'Votre colis est pris en charge par La Poste.', date: '2026-01-09T12:00:00+01:00', country: 'FR', order: 2 };
    expect(parse([{ ...platform, order: 3 }, taken, announced]).events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    // Sorted at its departure platform again after it moved, the parcel is still on its way, not taken in charge again.
    const sorted = { group: 'ACHNAT', code: 'PC1', label: 'Votre envoi est trié sur sa plateforme de départ.', country: 'FR' };
    const looped = parse([
      { ...sorted, date: '2026-01-11T20:49:30+01:00', order: 7 }, { ...platform, date: '2026-01-11T20:49:25+01:00', order: 6 },
      { ...sorted, date: '2026-01-10T20:31:22+01:00', order: 5 }, { ...platform, date: '2026-01-10T20:31:17+01:00', order: 4 },
      { ...sorted, date: '2026-01-09T20:31:22+01:00', order: 3 }, { ...platform, date: '2026-01-09T20:31:17+01:00', order: 2 }, announced,
    ]);
    expect(looped).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(looped.events?.map((event) => event.stage))
      .toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered']);
  });

  it('reads the taking in charge La Poste\'s progress bar dates before the first platform scan as the acceptance', () => {
    const parse = (date: string, label = 'Votre Colissimo est pris en charge') => {
      const fixture = deliveredFixture();
      Object.assign(fixture[0]!.shipment, { isFinal: false, event: [
        { group: 'ACHNAT', code: 'ET1', label: 'Votre colis est en transit sur nos plateformes logistiques.', date: '2026-01-09T17:02:23+01:00', country: 'FR', order: 100 },
        { group: 'EXPANN', code: 'DR1', label: 'Votre Colissimo va bientôt nous être confié !', date: '2026-01-08T15:34:18+01:00', country: 'FR', order: 99 },
      ], timeline: [
        { id: 1, status: true, code: '', shortLabel: label, date, country: '' },
        { id: 2, status: true, code: 'ACHNAT', shortLabel: 'Il est en traitement dans notre réseau.' },
        { id: 3, status: true, code: 'AARNAT', shortLabel: 'Il est en cours de transport vers votre site de livraison.' },
        { id: 4, status: false, code: '', shortLabel: '' },
      ] });
      return parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER);
    };
    const result = parse('2026-01-09T16:50:04+01:00');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-01-09T17:02:23+01:00' });
    expect(result.events?.map((event) => [event.stage, event.time, event.provider_code])).toEqual([
      ['in_transit', '2026-01-09T17:02:23+01:00', 'ACHNAT/ET1'],
      ['accepted', '2026-01-09T16:50:04+01:00', undefined],
      ['registered', '2026-01-08T15:34:18+01:00', 'EXPANN/DR1'],
    ]);
    expect(result.events?.[1]).toEqual({ time: '2026-01-09T16:50:04+01:00', description: 'Votre Colissimo est pris en charge', stage: 'accepted' });
    // Dated at or after the platform scan, before the announcement, without an offset or worded otherwise, the step adds nothing.
    for (const [date, label] of [['2026-01-09T17:02:23+01:00'], ['2026-01-08T12:00:00+01:00'], ['2026-01-09T16:50:04'],
      ['2026-01-09T16:50:04+01:00', 'Information reçue, colis préparé']] as [string, string?][]) {
      expect(parse(date, label).events?.map((event) => event.stage), `${date} ${label}`).toEqual(['accepted', 'registered']);
    }
  });

  it('uses timeline data when an announced parcel has no event history', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.isFinal = false;
    fixture[0]!.shipment.event = [];
    fixture[0]!.shipment.timeline = [{
      id: 1,
      shortLabel: 'Information reçue, colis préparé',
      date: '2026-01-02T17:54:00+01:00',
      status: true,
      code: 'ACCEPT',
    }];

    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'pending',
      last_update: '2026-01-02T17:54:00+01:00',
      events: [],
    });
  });

  it('normalizes Chronopost shipments returned by the same unified API', () => {
    const chronopostNumber = 'PZ999999987JF';
    const fixture = deliveredFixture();
    fixture[0]!.shipment.idShip = chronopostNumber;
    fixture[0]!.shipment.product = 'chronopost';
    fixture[0]!.shipment.event = [{
      group: '',
      code: 'DI1',
      label: 'Livraison effectuée',
      date: '2026-08-13T09:55:00+02:00',
      country: '',
      order: 100,
      recipientAddress: '2 rue de l’Exemple, 99999 VILLE EXEMPLE',
    }];

    const result = parseLaPosteTrackingResponse(fixture, chronopostNumber);
    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'Livraison effectuée',
      delivery_carrier: 'chronopost',
      events: [{ provider_code: 'DI1', stage: 'delivered' }],
    });
    expect(result.delivery_tracking_number).toBeUndefined();
    // The shipment's address first, else the one a scan states.
    expect(result.receiver_address).toBe("1 rue de l'Exemple, 99999 VILLE EXEMPLE");
    delete (fixture[0]!.shipment as { recipient?: unknown }).recipient;
    expect(parseLaPosteTrackingResponse(fixture, chronopostNumber).receiver_address).toBe('2 rue de l’Exemple, 99999 VILLE EXEMPLE');
    fixture[0]!.shipment.event[0]!.recipientAddress = '';
    expect(parseLaPosteTrackingResponse(fixture, chronopostNumber).receiver_address).toBeUndefined();
  });

  it('hands a Chronopost item to Chronopost, under the identity the feed answered', () => {
    const fixture = deliveredFixture();
    Object.assign(fixture[0]!.shipment, { idShip: 'XA123456785FR', product: 'Chronopost', contextData: {
      partner: { name: 'Posti', reference: 'LOCAL12345' },
    } });
    const result = parseLaPosteTrackingResponse(fixture, 'XA123456785FR');
    expect(result).toMatchObject({ delivery_carrier: 'chronopost' });
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(deliveryHandoff('la-poste', 'XA123456785FR', result))
      .toEqual({ carrier: 'chronopost', number: 'XA123456785FR', basis: 'partner' });
    Object.assign(fixture[0]!.shipment, { idShip: '87001234567890I' });
    expect(parseLaPosteTrackingResponse(fixture, '87001234567890')).toMatchObject({
      delivery_carrier: 'chronopost', delivery_tracking_number: '87001234567890I',
    });
    fixture[0]!.shipment.product = 'colissimo';
    expect(parseLaPosteTrackingResponse(fixture, '87001234567890')).toMatchObject({
      delivery_carrier: 'posti', delivery_tracking_number: 'LOCAL12345',
    });
  });

  it('uses return semantics rather than treating every final event as delivered', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.event = [{
      group: '',
      code: 'DI2',
      label: 'Colis mis à disposition du vendeur suite à un retour',
      date: '2026-08-14T10:00:00+02:00',
      country: 'FR',
      order: 101,
      recipientAddress: '',
    }];

    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'exception',
      events: [{ stage: 'returned', provider_code: 'DI2' }],
    });
  });

  it('lets explicit incidents override codes and recognizes pickup readiness', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.isFinal = false;
    fixture[0]!.shipment.event = [{
      group: '',
      code: 'DR1',
      label: 'Incident : livraison impossible',
      date: '2026-08-14T10:00:00+02:00',
      country: 'FR',
      order: 101,
      recipientAddress: '',
    }];
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'exception',
      events: [{ stage: 'exception' }],
    });

    fixture[0]!.shipment.event = [{
      group: 'DISMAD',
      code: 'AG1',
      label: 'Votre colis est disponible au point de retrait',
      date: '2026-08-14T11:00:00+02:00',
      country: 'FR',
      order: 102,
      recipientAddress: '',
    }];
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'out_for_delivery',
      events: [{ stage: 'ready_for_pickup' }],
    });
  });

  it('declares the parcel stage so a pickup point is never read as out for delivery', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.isFinal = false;
    // The same sentence arrives under the delivery-round group; the code and the wording both say pickup.
    const waiting = 'Votre Colissimo vous attend dans votre point de retrait. Le délai de retrait est de 5 jours.';
    fixture[0]!.shipment.event = [{
      group: 'DISTOU', code: 'AG1', label: waiting,
      date: '2026-08-14T11:00:00+02:00', country: 'FR', order: 102, recipientAddress: '',
    }];
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      events: [{ stage: 'ready_for_pickup', provider_code: 'DISTOU/AG1' }],
    });
    expect(eventStage('DISTOU', '', waiting)).toBe('ready_for_pickup');
    expect(eventStage('', 'AG1', 'Colis mis à disposition au point de retrait')).toBe('ready_for_pickup');
    expect(eventStage('DISINS', 'AG1', 'Votre colis est disponible dans votre point de retrait pendant un délai de 15 jours calendaires.')).toBe('ready_for_pickup');
  });

  it('reads a missed delivery that announces the pickup point as a failed attempt', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.isFinal = false;
    fixture[0]!.shipment.event = [{
      group: 'DISIECHEC', code: 'MD3',
      label: 'Nous sommes passés mais nous n\'avons pu vous remettre votre colis. Il va être acheminé vers votre point de retrait.',
      date: '2026-08-14T08:00:00+02:00', country: 'FR', order: 101, recipientAddress: '',
    }];
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'exception',
      current_stage: 'failed_attempt',
      events: [{ stage: 'failed_attempt' }],
    });
    // The group alone is enough when La Poste rewords the sentence.
    expect(eventStage('DISIECHEC', 'MD3', 'Passage du facteur')).toBe('failed_attempt');
  });

  it('separates the entry into customs from the release', () => {
    expect(eventStage('AARIDOU', 'DO1', 'Les formalités import/export sont en cours sur votre colis.')).toBe('customs');
    expect(eventStage('', 'DO1', 'Votre colis est arrivé dans le pays de destination')).toBe('customs');
    expect(eventStage('AARENDDOU', 'DO2', 'Les formalités import/export de votre colis sont terminées et il poursuit son acheminement.')).toBe('in_transit');
    expect(eventStatus('AARIDOU', 'DO1', 'Les formalités import/export sont en cours sur votre colis.', true)).toBe('in_transit');
  });

  it('reads a letter from abroad through customs in France, and on to its delivery once released', () => {
    const data = deliveredFixture();
    const scans = [
      { group: 'DESLIVD', code: 'DI1', label: 'Votre envoi est distribué.', date: '2026-07-16T11:42:10+02:00', country: 'FR', order: 6 },
      { group: 'DISTOU', code: 'MD1', label: 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.', date: '2026-07-16T07:31:02+02:00', country: 'FR', order: 5 },
      { group: 'AARENDDOU', code: 'DO2', label: 'Les formalités d’importation sont terminées sur votre envoi et il poursuit son acheminement.', date: '2026-07-14T16:05:44+02:00', country: 'FR', order: 4 },
      { group: 'ACHDOU', code: 'PC1', label: 'Les formalités d’importation sont en cours sur votre envoi.', date: '2026-07-13T09:18:27+02:00', country: 'FR', order: 3 },
      { group: 'ACHFR', code: 'ET3', label: 'Votre envoi vient d\'arriver en France.', date: '2026-07-12T22:50:12+02:00', country: 'FR', order: 2 },
      { group: 'ACHORI', code: 'ET2', label: 'Votre envoi est prêt à quitter son pays d\'origine', date: '2026-07-08T16:10:00+02:00', country: 'CN', order: 1 },
    ];
    const read = (from: number, isFinal = false) => {
      Object.assign(data[0]!.shipment, { product: 'Lettre et PPI import suivi', isFinal, event: scans.slice(from) });
      return parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    };
    const held = read(3);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-07-13T09:18:27+02:00',
      last_status_text: 'Les formalités d’importation sont en cours sur votre envoi.' });
    expect(held.events?.map((event) => [event.time, event.location, event.stage])).toEqual([
      ['2026-07-13T09:18:27+02:00', 'FR', 'customs'], ['2026-07-12T22:50:12+02:00', 'FR', 'in_transit'], ['2026-07-08T14:10:00+08:00', 'CN', 'in_transit'],
    ]);
    expect(read(2)).toMatchObject({ current_stage: 'in_transit' });
    const delivered = read(0, true);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-07-16T11:42:10+02:00' });
    expect(delivered.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'customs', 'in_transit', 'in_transit']);
  });

  it('stages the sort into the delivery round as out for delivery, for parcels and letters', () => {
    for (const item of ['colis', 'envoi']) {
      const label = `Votre ${item} est sur son site de distribution. Nous le préparons pour le mettre en livraison.`;
      const data = deliveredFixture();
      data[0]!.shipment.event = [{ group: 'DISTOU', code: 'MD1', label, date: '2026-01-01T12:00:00Z', country: 'FR', order: 1 }];
      expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER)).toMatchObject({
        status: 'out_for_delivery', current_stage: 'out_for_delivery', events: [{ stage: 'out_for_delivery' }],
      });
    }
    expect(eventStage('DISTOU', 'MD1', 'Votre colis est en cours de livraison')).toBe('out_for_delivery');
  });

  it('does not confuse a delivery driver or a future delivery with delivery', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.isFinal = false;
    fixture[0]!.shipment.event = [{
      group: '',
      code: '',
      label: 'En cours de livraison par le livreur',
      date: '2026-08-14T11:00:00+02:00',
      country: 'FR',
      order: 102,
      recipientAddress: '',
    }];
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'out_for_delivery',
      events: [{ stage: 'out_for_delivery' }],
    });

    fixture[0]!.shipment.event[0]!.label = 'Votre colis va être livré prochainement';
    expect(parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER)).toMatchObject({
      status: 'in_transit',
      events: [{ stage: 'in_transit' }],
    });
  });

  it('reads a Colissimo partner scan abroad as the wall clock under the Paris offset', () => {
    const data = deliveredFixture();
    data[0]!.shipment.event = [
      { group: 'DESLIVD', code: 'DI1', label: 'Votre colis a été livré', date: '2026-07-06T15:40:00+02:00', country: 'FI', order: 3 },
      { group: 'DISINTAS', code: 'ET3', label: 'Votre colis est arrivé dans le pays de destination', date: '2026-07-05T20:25:00+02:00', country: 'FI', order: 2 },
      { group: 'ACHINT', code: 'ET1', label: 'Votre colis est en cours d\'acheminement', date: '2026-07-04T18:00:00+02:00', country: 'FR', order: 1 },
    ];
    const result = parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-07-06T15:40:00+03:00', '2026-07-05T20:25:00+03:00', '2026-07-04T18:00:00+02:00',
    ]);
    expect(result).toMatchObject({ last_update: '2026-07-06T15:40:00+03:00', delivered_at: '2026-07-06T15:40:00+03:00' });

    // Switzerland keeps Paris's clock; a country with several keeps the wall clock alone.
    data[0]!.shipment.event[0]!.country = 'CH';
    data[0]!.shipment.event[1]!.country = 'US';
    const placed = parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    expect(Date.parse(placed.events![0]!.time!)).toBe(Date.parse('2026-07-06T15:40:00+02:00'));
    expect(placed.events?.[1]).toMatchObject({ time: '', local_time: '2026-07-05T20:25:00', location: 'US' });
    data[0]!.shipment.event.shift();
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-07-05T20:25:00' });
  });

  it('reads an imported letter\'s partner scan as the wall clock read as UTC', () => {
    const data = deliveredFixture();
    data[0]!.shipment.product = 'Lettre et PPI import suivi';
    data[0]!.shipment.event = [
      { group: 'ACHORI', code: 'ET2', label: 'Votre courrier est prêt à quitter son pays d\'origine', date: '2026-07-08T16:10:00+02:00', country: 'IN', order: 2 },
      { group: 'EDRINT', code: 'PC2', label: 'Votre courrier a été déposé chez notre partenaire', date: '2026-07-09T21:15:00+02:00', country: 'GB', order: 1 },
    ];
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-07-08T14:10:00+05:30', '2026-07-09T19:15:00+01:00',
    ]);

    // Its arrival and transit in France keep the feed's instant, as its delivery scans do, in Monaco too.
    const imported = deliveredFixture();
    imported[0]!.shipment.product = 'Lettre et PPI import suivi';
    imported[0]!.shipment.event = [
      { group: 'DISTOU', code: 'MD1', label: 'Votre envoi est sur son site de distribution.', date: '2026-07-11T07:57:29+02:00', country: 'MC', order: 3 },
      { group: 'ACHNAT', code: 'ET1', label: 'Votre envoi est en transit sur nos plateformes.', date: '2026-07-10T00:44:59+02:00', country: 'FR', order: 2 },
      { group: 'ACHFR', code: 'ET3', label: 'Votre envoi vient d\'arriver en France.', date: '2026-07-09T15:59:49+02:00', country: 'FR', order: 1 },
    ];
    expect(parseLaPosteTrackingResponse(imported, TRACKING_NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-07-11T07:57:29+02:00', '2026-07-10T00:44:59+02:00', '2026-07-09T15:59:49+02:00',
    ]);

    // Other products keep the feed's instant until their partner scans are compared.
    data[0]!.shipment.product = 'Lettre recommandée';
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-07-08T16:10:00+02:00', '2026-07-09T21:15:00+02:00',
    ]);
  });

  it('reads the partner scan of a tracked letter sent abroad as the wall clock read as UTC', () => {
    // Live shape: a Dutch scan reached the feed before the instant it was labelled.
    const letter = 'LA000000000FR';
    const data = deliveredFixture();
    data[0]!.shipment.idShip = letter;
    data[0]!.shipment.product = 'Lettre suivie internationale';
    data[0]!.shipment.event = [
      { group: 'DISINTAS', code: 'ET3', label: 'Votre envoi poursuit son acheminement sur son territoire de destination.', date: '2026-07-09T18:16:00+02:00', country: 'NL', order: 2 },
      { group: 'ACHORI', code: 'ET2', label: 'Votre envoi est prêt à partir de son territoire d’expédition.', date: '2026-07-08T18:01:00+02:00', country: 'FR', order: 1 },
    ];
    expect(parseLaPosteTrackingResponse(data, letter).events?.map((event) => event.time)).toEqual([
      '2026-07-09T16:16:00+02:00', '2026-07-08T18:01:00+02:00',
    ]);
    // A Colissimo item keeps its own reading, and a domestic number the feed's instant.
    data[0]!.shipment.product = 'Colissimo';
    expect(parseLaPosteTrackingResponse(data, letter).events?.[0]?.time).toBe('2026-07-09T18:16:00+02:00');
    data[0]!.shipment.product = 'Lettre suivie internationale';
    data[0]!.shipment.idShip = TRACKING_NUMBER;
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).events?.[0]?.time).toBe('2026-07-09T18:16:00+02:00');
  });

  it('keeps the feed\'s instant for scans in France and its overseas departments', () => {
    const data = deliveredFixture();
    data[0]!.shipment.event = [
      { group: 'DESLIVD', code: 'DI1', label: 'Votre colis a été livré', date: '2026-07-06T15:40:00+02:00', country: 'RE', order: 2 },
      { group: 'ACHINT', code: 'ET1', label: 'Votre colis est en cours d\'acheminement', date: '2026-07-04T18:00:00+02:00', country: 'FR', order: 1 },
    ];
    expect(parseLaPosteTrackingResponse(data, TRACKING_NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-07-06T15:40:00+02:00', '2026-07-04T18:00:00+02:00',
    ]);
  });

  it('rejects provider errors and responses for another parcel', () => {
    let providerError: unknown;
    try {
      parseLaPosteTrackingResponse([{
        returnCode: 104,
        returnMessage: 'Unknown shipment',
      }], TRACKING_NUMBER);
    } catch (error) {
      providerError = error;
    }
    expect(providerError).toMatchObject({
      name: 'LaPosteTrackingError',
      kind: 'not_found',
      code: 104,
      message: 'La Poste could not locate the shipment',
      status: 404,
    });
    expect(String(providerError)).not.toContain('Unknown shipment');

    const fixture = deliveredFixture();
    fixture[0]!.shipment.idShip = 'ZZ12345678901';
    expect(() => parseLaPosteTrackingResponse(fixture, TRACKING_NUMBER))
      .toThrow('different shipment');
  });

  it('takes back the delivery day once an undelivered answer gives none', () => {
    const waiting = deliveredFixture();
    const shipment = waiting[0]!.shipment;
    Object.assign(shipment, { isFinal: false, timeline: [] });
    shipment.event[1] = { ...shipment.event[1]!, group: 'DISILIEU', code: 'MD2',
      label: 'Vous avez choisi de vous faire livrer dans un point postal. Votre colis va y être acheminé.' };
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER)).toMatchObject({ expected_delivery: '2026-01-09' });
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER).expected_delivery_withdrawn).toBeUndefined();
    delete (shipment as Partial<typeof shipment>).estimDate;
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER)).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    // A date La Poste gives in a shape the adapter cannot read takes nothing back.
    shipment.estimDate = '2026-02-30T18:00:00+01:00';
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER).expected_delivery_withdrawn).toBeUndefined();
    // Nor does a delivered item, or one another carrier delivers, whose own tracking dates it.
    shipment.estimDate = '';
    Object.assign(shipment, { contextData: { partner: { name: 'Posti', reference: 'CW123456785FR' } } });
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER).expected_delivery_withdrawn).toBeUndefined();
    const delivered = deliveredFixture();
    Object.assign(delivered[0]!.shipment, { isFinal: false, estimDate: '' });
    expect(parseLaPosteTrackingResponse(delivered, TRACKING_NUMBER)).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    expect(parseLaPosteTrackingResponse(delivered, TRACKING_NUMBER).expected_delivery_withdrawn).toBeUndefined();
  });

  it('reads the last day to collect at a post office, which La Poste can also give as its estimate', () => {
    const reply = (endDepositDate: unknown) => {
      const data = deliveredFixture();
      const shipment = data[0]!.shipment;
      Object.assign(shipment, { isFinal: false, timeline: [], estimDate: '2026-01-27T01:00:00+01:00',
        contextData: { removalPoint: { type: 'LP', name: 'BUREAU EXEMPLE', endDepositDate } } });
      shipment.event[1] = { ...shipment.event[1]!, group: 'DISINS', code: 'AG1',
        label: 'Votre colis est disponible dans votre point de retrait.' };
      return parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    };
    expect(reply('2026-01-27T01:00:00.000')).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'BUREAU EXEMPLE',
      pickup_deadline: '2026-01-27', expected_delivery: null, expected_delivery_withdrawn: true });
    // A shop or locker gives no such day, and the estimate stands.
    const shop = reply(null);
    expect(shop).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: '2026-01-27' });
    expect(shop.pickup_deadline).toBeUndefined();
    // The day stays in the feed after the parcel left the post office.
    const collected = deliveredFixture();
    Object.assign(collected[0]!.shipment, { contextData: { removalPoint: { type: 'LP', name: 'BUREAU EXEMPLE', endDepositDate: '2026-01-27T01:00:00.000' } } });
    expect(parseLaPosteTrackingResponse(collected, TRACKING_NUMBER).pickup_deadline).toBeUndefined();
  });

  it('reads the next round a missed parcel is promised as the expected delivery, over an estimate that passed', () => {
    const missed = (date: string, estimDate = '', isFinal = false) => {
      const data = deliveredFixture();
      const shipment = data[0]!.shipment;
      Object.assign(shipment, { isFinal, timeline: [], estimDate });
      shipment.event[1] = { ...shipment.event[1]!, group: 'DISIPPREZ', code: 'MD3', date,
        label: "Votre colis n'a pas pu vous être remis. Il sera mis en livraison demain (hors dimanche et jours fériés)." };
      return parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    };
    const thursday = missed('2026-01-08T11:14:50+01:00');
    expect(thursday).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-01-09' });
    expect(thursday).not.toHaveProperty('expected_delivery_withdrawn');
    // A Saturday, and a Thursday before a holiday.
    expect(missed('2026-01-10T11:14:50+01:00', '2026-01-10T01:00:00+01:00').expected_delivery).toBe('2026-01-12');
    expect(missed('2026-12-24T11:14:50+01:00').expected_delivery).toBe('2026-12-26');
    expect(missed('2026-01-08T11:14:50+01:00', '2026-01-14T01:00:00+01:00').expected_delivery).toBe('2026-01-14');
    // La Poste is done with the parcel.
    expect(missed('2026-01-08T11:14:50+01:00', '', true).expected_delivery).toBeNull();
  });

  it('reads the scans after a return as the way back once the parcel is in France again or its sender has it', () => {
    const history = (...rows: Array<[group: string, code: string, label: string, country: string]>) => {
      const data = deliveredFixture();
      Object.assign(data[0]!.shipment, { event: rows.map(([group, code, label, country], index) => (
        { group, code, label, country, order: rows.length - index, date: `2026-01-${String(20 - index).padStart(2, '0')}T10:00:00+01:00` })) });
      const result = parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
      return { result, stages: result.events!.map((event) => event.stage) };
    };
    const delivered = ['DESLIVD', 'DI1', 'Votre colis est livré.'] as const;
    const round = ['DISTOU', 'MD1', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.'] as const;
    const sorted = ['ACHNAT', 'ET1', 'Votre colis est en transit sur nos plateformes logistiques.'] as const;
    const decided = ['AARIREXP', 'RE1', "Votre colis n'a pas pu être livré, il va être retourné à l'expéditeur."] as const;
    const abroad = history([...delivered, 'FR'], [...round, 'FR'], [...sorted, 'FR'], [...decided, 'PT'], [...round, 'PT'], [...sorted, 'FR']);
    expect(abroad.stages).toEqual(['returned', 'exception', 'exception', 'exception', 'out_for_delivery', 'in_transit']);
    expect(abroad.result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(abroad.result.delivered_at).toBeUndefined();
    const received = history(['DESLREXP', 'DI2', 'Votre envoi a été distribué à son expéditeur suite à un retour.', 'FR'], [...delivered, 'FR'], [...round, 'FR'], [...decided, 'FR']);
    expect(received.stages).toEqual(['returned', 'returned', 'exception', 'exception']);
    // Decided abroad and again in France: the way back starts at the first.
    expect(history([...delivered, 'FR'], [...decided, 'FR'], [...sorted, 'FR'], [...decided, 'PT'], [...sorted, 'FR']).stages)
      .toEqual(['returned', 'exception', 'exception', 'exception', 'in_transit']);
    // An import refused at its origin, or on the way, that left again: France is where its recipient is.
    for (const country of ['CN', 'LV']) {
      const imported = history([...delivered, 'FR'], [...round, 'FR'], [...sorted, 'FR'], [...decided, country], [...sorted, 'CN']);
      expect(imported.stages).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'exception', 'in_transit']);
      expect(imported.result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    // So is one that passed France before it was missent to a country that turned it back.
    expect(history([...delivered, 'FR'], [...sorted, 'FR'], [...decided, 'DE'], [...sorted, 'FR'], [...sorted, 'CN']).result)
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // The sender's receipt ends the way back that began with the first decision since the last round.
    const receipt = ['DESLREXP', 'DI2', 'Votre envoi a été distribué à son expéditeur suite à un retour.', 'FR'] as const;
    expect(history([...receipt], [...decided, 'FR'], [...sorted, 'FR'], [...decided, 'FR'], [...round, 'FR'], [...decided, 'FR']).stages)
      .toEqual(['returned', 'exception', 'exception', 'exception', 'out_for_delivery', 'exception']);
    // Delivered abroad after all, or by the French depot that meant to return it: the recipient has it.
    expect(history([...delivered, 'PT'], [...decided, 'PT'], [...sorted, 'FR']).result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(history([...delivered, 'FR'], [...round, 'FR'], [...decided, 'FR'], [...sorted, 'FR']).stages).toEqual(['delivered', 'out_for_delivery', 'exception', 'in_transit']);
  });

  it('reads the receipt confirmed after the delivery as a notice on it, and alone as the delivery', () => {
    const history = (...rows: Array<[group: string, code: string, label: string]>) => {
      const data = deliveredFixture();
      Object.assign(data[0]!.shipment, { event: rows.map(([group, code, label], index) => (
        { group, code, label, country: 'FR', order: rows.length - index, date: `2026-01-${20 - index}T10:00:00+01:00` })) });
      return parseLaPosteTrackingResponse(data, TRACKING_NUMBER);
    };
    const confirmed = ['DESCFM', 'DI1', 'La réception de votre envoi a bien été confirmée.'] as const;
    const delivered = ['DESLIVD', 'DI1', 'Votre colis est livré.'] as const;
    const round = ['DISTOU', 'MD1', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.'] as const;
    const after = history([...confirmed], [...delivered], [...round]);
    expect(after.events!.map((event) => [event.stage, event.stage_source ?? null]))
      .toEqual([['delivered', 'none'], ['delivered', null], ['out_for_delivery', null]]);
    expect(after).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Votre colis est livré.',
      delivered_at: '2026-01-19T10:00:00+01:00' });
    const alone = history([...confirmed], [...round]);
    expect(alone.events![0]).toMatchObject({ stage: 'delivered', provider_code: 'DESCFM/DI1' });
    expect(alone.events![0]!.stage_source).toBeUndefined();
    expect(alone).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-20T10:00:00+01:00' });
    // The sender's receipt of a returned parcel keeps it returned.
    const returned = history([...confirmed], ['DESLREXP', 'DI2', 'Votre envoi a été distribué à son expéditeur suite à un retour.'],
      ['AARIREXP', 'RE1', "Votre colis n'a pas pu être livré, il va être retourné à l'expéditeur."]);
    expect(returned.events!.map((event) => event.stage)).toEqual(['returned', 'returned', 'exception']);
    expect(returned).toMatchObject({ current_stage: 'returned' });
    expect(returned.delivered_at).toBeUndefined();
  });

  it('reads the slot La Poste gives beside its day, whose hours come under another date', () => {
    const waiting = deliveredFixture();
    const shipment = waiting[0]!.shipment;
    Object.assign(shipment, { isFinal: false, timeline: [], estimDate: '2026-01-12T01:00:00+01:00',
      estimHourMin: '2026-01-09T07:00:00+01:00', estimHourMax: '2026-01-09T11:00:00+01:00' });
    shipment.event[1] = { ...shipment.event[1]!, group: 'DISARR', code: 'EP1', label: 'Votre colis est en cours de traitement sur le site de tri local.' };
    expect(parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER))
      .toMatchObject({ expected_delivery_from: '2026-01-12T07:00:00+01:00', expected_delivery: '2026-01-12T11:00:00+01:00' });
    // Hours that name no slot leave the day.
    for (const hours of [{ estimHourMin: '2026-01-09T11:00:00+01:00' }, { estimHourMin: null }, { estimHourMin: '07:00' }]) {
      Object.assign(shipment, hours);
      const result = parseLaPosteTrackingResponse(waiting, TRACKING_NUMBER);
      expect(result.expected_delivery).toBe('2026-01-12');
      expect(result.expected_delivery_from).toBeUndefined();
    }
  });

  it('rejects null provider codes and impossible calendar dates', () => {
    const nullCode = deliveredFixture();
    nullCode[0]!.returnCode = null as unknown as number;
    expect(() => parseLaPosteTrackingResponse(nullCode, TRACKING_NUMBER))
      .toThrow('tracking is unavailable');

    const invalidDates = deliveredFixture();
    invalidDates[0]!.shipment.isFinal = false;
    invalidDates[0]!.shipment.estimDate = '2026-02-30T18:00:00+01:00';
    invalidDates[0]!.shipment.event[1]!.date = '2026-02-30T11:14:50+01:00';
    const result = parseLaPosteTrackingResponse(invalidDates, TRACKING_NUMBER);
    expect(result.expected_delivery).toBeNull();
    expect(result.events?.[0]?.time).toBe('');
  });
});

describe('La Poste in the reader\'s language', () => {
  /** A delivered parcel whose scans La Poste words in its table, and one it does not. */
  function wordedFixture(): LaPosteResponse[] {
    const fixture = deliveredFixture();
    const scan = (group: string, code: string, label: string, date: string, order: number): LaPosteEvent => ({ group, code, label, date, country: 'FR', order });
    fixture[0]!.shipment.event = [
      scan('EXPANN', 'DR1', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', '2026-01-05T09:00:00+01:00', 1),
      scan('EDRDEP', 'PC1', 'Votre colis a été déposé dans un point postal.', '2026-01-06T15:20:00+01:00', 2),
      scan('ACHNAT', 'TR1', 'Votre colis est en transit', '2026-01-07T10:42:00+01:00', 3),
      scan('DISTOU', 'MD1', 'Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.', '2026-01-08T07:10:00+01:00', 4),
      scan('DESBAL', 'DI1', 'Votre colis est livré.', '2026-01-08T11:14:50+01:00', 5),
    ];
    return fixture;
  }
  const track = async (language?: string) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(wordedFixture()));
    const instance = adapter({ trawl: null, browserExecutablePath: null, recorder: recordingRecorder().recorder, env: {} });
    const result = await instance.track({ number: TRACKING_NUMBER, ...(language === undefined ? {} : { language }) });
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('lang')).toBe('fr');
    fetcher.mockRestore();
    return result;
  };

  it('words the scans for an English or German reader with La Poste\'s own sentences, and keeps French for any other', async () => {
    const french = await track();
    const english = await track('en-GB');
    const german = await track('de-AT');
    expect(english.events!.map((event) => event.description)).toEqual([
      'Your parcel has been delivered.',
      'Your parcel has arrived at its delivery hub. We are preparing its delivery.',
      'Votre colis est en transit',
      'Your parcel has been dropped off by the sender in a postal point.',
      'Your parcel will soon be handed over to us! It is being prepared by the sender.',
    ]);
    expect(english.last_status_text).toBe('Your parcel has been delivered.');
    // La Poste's German words the delivery as one under way: that scan stays French.
    expect(german.events!.map((event) => event.description)).toEqual([
      'Votre colis est livré.',
      'Ihr Paket befindet sich an seinem Zustellungsort. Es wird von uns für die Zustellung vorbereitet.',
      'Votre colis est en transit',
      'Ihr Paket wurde vom Absender in einer Poststelle abgegeben.',
      'Ihr Paket wird uns in Kürze übergeben! Ihr Absender ist dabei, es vorzubereiten.',
    ]);
    expect(german.last_status_text).toBe('Votre colis est livré.');
    for (const worded of [english, german]) {
      expect({ ...worded, events: undefined, last_status_text: undefined }).toEqual({ ...french, events: undefined, last_status_text: undefined });
      const unworded = (events: CarrierResult['events']) => events!.map((event) => ({ ...event, description: '' }));
      expect(unworded(worded.events)).toEqual(unworded(french.events));
    }
    for (const language of ['fr-FR', 'es', 'it-IT', 'zh', '']) expect(await track(language)).toEqual(french);
    expect(french.events![0]!.description).toBe('Votre colis est livré.');
  });

  it('leaves a scan inside the destination country in French where La Poste words it as still on its way there', () => {
    const inside = "Votre colis est en cours d'acheminement dans son pays de destination.";
    expect(laPosteSentence('AARENDDOU/DO2', inside, 'de')).toBe(inside);
    expect(laPosteSentence('AARENDDOU/DO2', inside, 'en')).toBe('Your parcel is on its way in its destination country.');
    for (const item of ['Votre colis', 'Votre envoi']) {
      const onward = `${item} poursuit son acheminement sur son territoire de destination.`;
      for (const language of LA_POSTE_LANGUAGES) expect(laPosteSentence('DISINTAS/ET3', onward, language)).toBe(onward);
    }
  });

  it('reads a worded scan as its French under its code, and keeps its identity', () => {
    const GROUPS: Record<string, string> = {
      AG1: 'DISMAD', DI1: 'DESBAL', DO2: 'AARENDDOU', DR1: 'EXPANN', EP1: 'DISARR', ET1: 'ACHNAT', ET2: 'ACHORI', ET3: 'DISINTAS',
      MD1: 'DISTOU', PB1: 'DISIRST', PC1: 'EDRDEP', PC2: 'EDRINT',
    };
    for (const sentence of LA_POSTE_SENTENCES) {
      for (const language of LA_POSTE_LANGUAGES) {
        const worded = sentence[language];
        if (!worded) {
          expect(laPosteSentence(`${GROUPS[sentence.code]}/${sentence.code}`, sentence.fr, language)).toBe(sentence.fr);
          continue;
        }
        for (const providerCode of [`${GROUPS[sentence.code]}/${sentence.code}`, sentence.code]) {
          expect(laPosteSentence(providerCode, sentence.fr, language)).toBe(worded);
          expect(laPosteSentence(providerCode, ` ${sentence.fr.replace(/'/g, '’')}`, language)).toBe(worded);
          const read = laPosteFrench(providerCode, worded);
          expect(read).toBeDefined();
          expect(statusMap.stage(providerCode, worded)).toBe(statusMap.stage(providerCode, sentence.fr));
          expect(statusMapAnswer({ carrier: 'la-poste', providerCode, description: worded }))
            .toEqual(statusMapAnswer({ carrier: 'la-poste', providerCode, description: sentence.fr }));
        }
        // The same sentence under another code is another scan.
        expect(laPosteSentence('ACHNAT/XX9', sentence.fr, language)).toBe(sentence.fr);
        expect(laPosteFrench('ACHNAT/XX9', worded)).toBeUndefined();
      }
    }
    // German words La Poste's two sentences for the handover alike; both are the acceptance.
    expect(laPosteFrench('EDRDEP/PC1', 'Ihre Sendung wurde La Poste übergeben.')).toBe('Votre envoi a été remis à La Poste.');
    // A scan La Poste words again keeps its instant and code, which identify it whatever its wording.
    expect(sameInstantIdentityPolicy('la-poste', { supportsScanMatching: true })).toMatchObject({ requireProviderCode: true });
    expect(sameInstantIdentityPolicy('la-poste', { supportsScanMatching: true })?.matches).toBeUndefined();
  });
});

describe('La Poste status vocabulary', () => {
  it('lets the code outrank the group and incident wording outrank both', () => {
    expect(eventStatus('EXPANN', 'MD1', 'Votre colis est en cours de livraison', true)).toBe('out_for_delivery');
    expect(eventStatus('DESBAL', 'DI1', 'Incident : livraison impossible', true)).toBe('exception');
    expect(eventStage('ACHNAT', 'PC1', 'Votre colis a été pris en charge')).toBe('accepted');
    const postponed = 'Votre colis ne peut être livré ce jour. Il sera mis en livraison au plus tôt.';
    expect(eventStatus('DISIRST', 'PB1', postponed, true)).toBe('exception');
    expect(eventStage('DISIRST', 'PB1', postponed)).toBe('failed_attempt');
    expect(eventStage('DISAADR', 'PB1', "L'adresse de livraison est incomplète et nous ne pouvons pas vous livrer votre colis.")).toBe('exception');
    expect(eventStage('DISAADR', 'PB1', "l'adresse indiquée sur votre envoi est incomplète ou incorrecte. Nous procédons à sa correction afin de permettre la distribution.")).toBe('exception');
    // A parcel sent the wrong way, which La Poste puts back on its route; the way on is not an error.
    expect(eventStage('ACHIECA', 'ET1', "Une erreur s'est produite dans l'acheminement de votre colis. Nous mettons tout en œuvre pour qu'il reprenne son parcours."))
      .toBe('exception');
    expect(eventStage('ACHNAT', 'ET1', "Votre colis est en cours d'acheminement vers la plate-forme logistique.")).toBe('in_transit');
    // La Poste's own list of its codes: an item customs holds, one it cannot deliver, a country crossed on the way.
    expect(statusMap.stage('DO3', 'Retenu en Douane')).toBe('customs');
    expect(statusMap.stage('ND1', 'Non distribuable')).toBe('exception');
    expect(statusMap.stage('ET4', 'En cours de traitement dans un pays de transit')).toBe('in_transit');
    expect(statusMap.stage('DI0', 'Distribué en lot')).toBe('delivered');
    expect(statusMap.stage('DI3', 'Retardé')).toBe('in_transit');
    const delayed = "Votre envoi n'a pas pu être distribué ce jour en raison d'une situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.";
    expect(eventStatus('DISIRST', 'PB1', delayed, true)).toBe('in_transit');
    expect(eventStage('DISIRST', 'PB1', delayed)).toBe('in_transit');
    // A packaging La Poste strengthened, told in the words of a delivery to come.
    const repacked = "Pour assurer sa livraison dans les meilleures conditions, nous avons dû renforcer l'emballage de votre colis.";
    expect(eventStage('AARIREF', 'PB2', repacked)).toBe('in_transit');
    expect(statusMap.stage('AARIREF/PB2', repacked)).toBe('in_transit');
    const released = "Les formalités d'importation de votre envoi sont terminées et il sera livré contre paiement de droits et taxes de douane.";
    expect(eventStatus('AARTAXDOU', 'DO2', released, true)).toBe('in_transit');
    expect(eventStage('AARTAXDOU', 'DO2', released)).toBe('in_transit');
    const expired = "Votre colis vous a attendu dans votre point de retrait jusqu'à la date limite. Nous sommes contraints de le renvoyer à l'expéditeur.";
    // A return is open until the parcel is back with its sender.
    expect(eventStage('AARIREXP', 'RE1', expired)).toBe('exception');
    expect(eventStatus('AARIREXP', 'RE1', expired, true)).toBe('exception');
    expect(eventStage('AARIREXP', 'RE1', "Votre Colissimo n'a pas pu vous être livré en raison d'un problème d'adresse. Il va être retourné à l'expéditeur."))
      .toBe('exception');
    expect(eventStage('RETOUR', '', "Votre colis est en cours de retour vers l'expéditeur.")).toBe('exception');
    expect(eventStage('DESLREXP', 'DI2', "Votre colis est livré à son expéditeur à la suite d'un retour.")).toBe('returned');
    expect(eventStage('DESMDREXP', '', 'Colis mis à disposition du vendeur suite à un retour')).toBe('returned');
    expect(eventStage('', '', "Votre colis est livré à son expéditeur à la suite d'un retour.")).toBe('returned');
    expect(statusMap.stage('AARIREXP/RE1', expired)).toBe('exception');
    expect(statusMap.stage('DESLREXP/DI2', "Votre colis est livré à son expéditeur à la suite d'un retour.")).toBe('returned');
    const paidAtDoor = 'Vous avez payé vos droits et taxes de douane lors de la distribution.';
    expect(eventStage('DESPAY', 'DO4', paidAtDoor)).toBe('delivered');
    expect(eventStatus('DESPAY', 'DO4', paidAtDoor, true)).toBe('delivered');
    // Paid online after the release asked for them: on its way to delivery, not back in customs.
    expect(eventStage('AARPAY', 'DO4', 'Les droits et taxes de douane de cet envoi ont été payés en ligne.')).toBe('in_transit');
    expect(statusMap.stage('AARPAY/DO4', 'Les droits et taxes de douane de cet envoi ont été payés en ligne.')).toBe('in_transit');
    expect(eventStage('EDRINT', 'PC2', "Votre colis a été déposé par l'expéditeur chez notre partenaire postal dans son pays d'origine.")).toBe('accepted');
    // The recipient chose a postal point: on its way there, not yet waiting.
    const chosen = 'Vous avez choisi de vous faire livrer dans un point postal. Votre colis va y être acheminé. Vous recevrez une notification dès que votre colis sera disponible.';
    expect(eventStage('DISILIEU', 'MD2', chosen)).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'la-poste', providerCode: 'DISILIEU/MD2', description: chosen })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The point chosen is unavailable: a problem La Poste is solving, not a parcel waiting at a point, though the
    // sentence names the choice of a pickup point.
    const unavailable = 'Vous aviez choisi une mise à disposition dans un point de retrait, celui-ci est temporairement '
      + 'indisponible. Nous travaillons à trouver une solution pour vous livrer le plus rapidement possible. Dès que votre '
      + 'Colissimo sera arrivé dans un point de retrait, vous recevrez une notification vous indiquant où et comment le récupérer.';
    expect(eventStage('DISILNA', 'MD2', unavailable)).toBe('exception');
    expect(eventStatus('DISILNA', 'MD2', unavailable, true)).toBe('exception');
    expect(eventStage('DISILNA', 'MD2', 'Votre point de retrait est temporairement fermé.')).toBe('exception');
    expect(statusMapAnswer({ carrier: 'la-poste', providerCode: 'DISILNA/MD2', description: unavailable })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMap.stage('DISILNA', unavailable)).toBe('exception');
    // The pickup code announcing the way to the usual point, home delivery being suspended: not there yet.
    const routed = 'La distribution à domicile est actuellement suspendue sur votre secteur. Votre colis va être acheminé vers votre point de retrait habituel.';
    expect(eventStage('AARIINS', 'AG1', routed)).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'la-poste', providerCode: 'AARIINS/AG1', description: routed })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    const announced = 'Votre Colissimo ne peut pas vous être livré, il sera mis à disposition dans votre point de retrait EXEMPLE.';
    expect(eventStage('AARIINS', 'AG1', announced)).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'la-poste', providerCode: 'AARIINS/AG1', description: announced })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(eventStage('DISINS', 'AG1', 'Votre colis est disponible dans votre point de retrait.')).toBe('ready_for_pickup');
  });
});

describe('La Poste adapter factory', () => {
  it.each(['87001234567890', '870999999999980'])('retrieves tracked mail without changing the numeric identifier: %s', async (number) => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.idShip = number;
    fixture[0]!.shipment.product = 'Envoi suivi';
    fixture[0]!.shipment.event[1]!.label = 'Votre envoi a été distribué.';
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(fixture));
    const instance = adapter({ trawl: null, browserExecutablePath: null, recorder: recordingRecorder().recorder, env: {} });

    await expect(instance.track({ number })).resolves.toMatchObject({ status: 'delivered' });
    expect(new URL(String(fetcher.mock.calls[0]![0])).pathname).toBe(`/ssu/sun/back/suivi-unifie/${number}`);

    const wrong = deliveredFixture();
    wrong[0]!.shipment.idShip = `${number.slice(0, -1)}2`;
    expect(() => parseLaPosteTrackingResponse(wrong, number)).toThrow('different shipment');
    expect(() => parseLaPosteTrackingResponse([{ returnCode: 104 }], number)).toThrow('could not locate');
  });

  it('accepts the feed answering a Smart Data number under its check character', () => {
    const fixture = deliveredFixture();
    fixture[0]!.shipment.idShip = '87001234567890I';
    expect(parseLaPosteTrackingResponse(fixture, '87001234567890')).toMatchObject({
      status: 'delivered', canonical_tracking_number: '87001234567890I',
    });
    expect(parseLaPosteTrackingResponse(fixture, '87001234567890I').canonical_tracking_number).toBeUndefined();
    fixture[0]!.shipment.idShip = '87001234567890J';
    expect(() => parseLaPosteTrackingResponse(fixture, '87001234567890')).toThrow('different shipment');
    fixture[0]!.shipment.idShip = '86601234567890N';
    expect(() => parseLaPosteTrackingResponse(fixture, '87001234567890')).toThrow('different shipment');
  });

  it('asks for a Colissimo delivered abroad under its own number, which DPD\'s number holds', async () => {
    // Synthetic. The depot, 68 for CB numbers or 59 for CW, then the eight digits of La Poste's number.
    const asked = '11706800000001', own = 'CB000000014FR';
    expect(laPosteTrackingApiUrl(asked)).toBe(`https://www.laposte.fr/ssu/sun/back/suivi-unifie/${own}?lang=fr`);
    expect(laPosteTrackingApiUrl('1152 5900 0000 01')).toContain('/CW000000014FR?');
    expect(laPosteTrackingUrl(asked)).toContain(`code=${own}`);
    const answer = (partner: object, idShip = own): LaPosteResponse[] => {
      const data = deliveredFixture();
      Object.assign(data[0]!.shipment, { idShip, contextData: { originCountry: 'FR', arrivalCountry: 'BE', partner } });
      return data;
    };
    const partner = { name: 'DPD', network: 'DPD', reference: asked, url: `https://www.dpdgroup.com/be/mydpd/my-parcels/search?parcelNumber=${asked}` };
    const result = parseLaPosteTrackingResponse(answer(partner), asked);
    expect(result).toMatchObject({
      canonical_tracking_number: own, destination_country: 'BE', delivery_carrier: 'dpd-be', delivery_tracking_number: asked,
    });
    expect(deliveryHandoff('la-poste', asked, result)).toEqual({ carrier: 'dpd-be', number: asked, basis: 'partner' });
    expect(parseLaPosteTrackingResponse(answer({ ...partner, name: 'Seur', url: '' }), asked)).toMatchObject({ delivery_carrier: 'seur' });
    // La Poste naming another number, or none, for its Colissimo leaves the number asked to DPD.
    for (const other of [{ ...partner, reference: '11766800000001' }, { name: 'DPD' }, {}]) {
      expect(() => parseLaPosteTrackingResponse(answer(other), asked)).toThrow(NotFoundError);
    }
    expect(() => parseLaPosteTrackingResponse(answer(partner, 'CB000000028FR'), asked)).toThrow('different shipment');
    // Another depot's, and another product's, are requested as they are.
    for (const number of ['11606800000001', '11707000000001']) expect(laPosteTrackingApiUrl(number)).toContain(`/${number}?`);
    const lookup = new LaPosteTracker({ fetcher: async () => Response.json(answer({})) }).fetch(asked);
    await expect(lookup).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('declares the direct and retry tiers and fetches the bounded official endpoint', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json(deliveredFixture()),
    );
    const { recorder } = recordingRecorder();
    const instance = adapter({ trawl: null, browserExecutablePath: null, recorder, env: {} });

    expect(instance.id).toBe('la-poste');
    expect(instance.steps).toEqual(['direct', 'retry']);
    await expect(instance.track({ number: TRACKING_NUMBER })).resolves.toMatchObject({
      status: 'delivered',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [requested, init] = fetcher.mock.calls[0]!;
    expect(new URL(String(requested)).searchParams.get('lang')).toBe('fr');
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
  });
});
