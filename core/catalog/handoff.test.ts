import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryHandoff, hasDirectHandoffAdapter, noHistoryHandoff } from './handoff.js';
import { followsPartnerNumbers, partnerNumberOwner } from './partners.js';
import { AUTOMATIC_CARRIER_IDS, CARRIER_DEFINITIONS, requiredRequirements } from './definitions.js';
import { nationalPostCandidate } from './hints.js';
import { recognitionAskedCarriers } from './recognition.js';
import { AdapterRegistry } from '../adapter/index.js';
import { detectCarrierMatch } from '../detection/index.js';
import { carrierErrorKind, IndeterminateError, NoHistoryError } from '../errors/index.js';
import { normalizeCarrierResult, type CarrierResult } from '../result/index.js';
import { NOOP_RECORDER } from '../telemetry/index.js';
import { REGISTRY } from '../../generated/registry.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';

afterEach(() => { vi.unstubAllGlobals(); });

describe('general delivery handoff candidates', () => {
  it('keeps tracking history when optional partner evidence is malformed', () => {
    expect(normalizeCarrierResult({ delivery_carrier: 'posti', destination_country: 'FI' }))
      .toMatchObject({ delivery_carrier: 'posti', destination_country: 'FI' });
    for (const hints of [
      { delivery_carrier: 'unregistered-carrier', delivery_tracking_number: 'LOCAL12345' },
      { delivery_carrier: 123 },
      { delivery_carrier: 'posti', delivery_tracking_number: { invalid: true } },
      { delivery_carrier: 'posti', delivery_tracking_number: 'bad?number' },
      { destination_country: 'Finland' },
      { destination_country: 123 },
    ]) {
      const result = normalizeCarrierResult({ status: 'delivered', events: [{ description: 'Delivered' }], ...hints });
      expect(result).toMatchObject({ status: 'delivered', events: [{ description: 'Delivered' }] });
      expect(result.delivery_carrier).toBeUndefined();
      expect(result.delivery_tracking_number).toBeUndefined();
      expect(result.destination_country).toBeUndefined();
    }
  });
  it('chooses the declared delivery partner, including a distinct local number', () => {
    expect(deliveryHandoff('la-poste', 'CW123456785FR', {
      destination_country: 'FI', delivery_carrier: 'posti', delivery_tracking_number: 'LOCAL12345',
    })).toEqual({ carrier: 'posti', number: 'LOCAL12345', basis: 'partner' });
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier: 'usps' })?.carrier).toBe('usps');
  });
  it.each(['XX', 'IN', undefined])('does not guess an operator without a supported destination: %s', (destination_country) => {
    for (const number of ['CW123456785FR', 'LX123456785CH', '1234567890']) {
      expect(deliveryHandoff('la-poste', number, { destination_country })).toBeNull();
    }
  });
  it.each([['FI', 'posti'], ['CH', 'swiss-post'], ['FR', 'la-poste'], ['US', 'usps'], ['SE', 'postnord'], ['Sweden', 'postnord'],
    ['AU', 'australia-post'], ['Australia', 'australia-post'], ['PL', 'poczta-polska'], ['Poland', 'poczta-polska'],
    ['UA', 'ukrposhta'], ['Ukraine', 'ukrposhta'], ['IT', 'poste-italiane'], ['Italy', 'poste-italiane'],
    ['TW', 'chunghwa-post'], ['Taiwan', 'chunghwa-post'], ['RS', 'posta-srbije'], ['Serbia', 'posta-srbije'],
    ['IL', 'israel-post'], ['Israel', 'israel-post'], ['RE', 'la-poste'], ['PR', 'usps']])(
    'proposes one national post for a checksum-valid postal reference going to %s', (destination_country, target) => {
      expect(deliveryHandoff('spring-gds', 'LX999999987NL', { destination_country }))
        .toEqual({ carrier: target, number: 'LX999999987NL', basis: 'destination' });
    },
  );
  it('proposes a national post only for a postal number its adapter looks up', async () => {
    const clock = fakeBudgetClock();
    const regions = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)));
    // Registered, tracked letter, parcel, EMS and customs-label items issued abroad.
    const proposals = regions.flatMap((destination_country) => ['RA', 'LX', 'CP', 'EA', 'UA'].map((service) =>
      deliveryHandoff('aliexpress', `${service}123456799CN`, { destination_country }))).filter((proposal) => proposal !== null);
    expect(proposals.map(({ carrier }) => carrier)).toContain('australia-post');
    for (const { carrier, number } of proposals) {
      const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
      vi.stubGlobal('fetch', fetcher);
      const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
      expect(registry.has(carrier), carrier).toBe(true);
      // Some adapters refuse synchronously, before returning a promise.
      const error = await clock.settle((async () => registry.for(carrier)!.track({ number, postcode: null }, { budgetMs: 2_000 }))()
        .catch((caught: unknown) => caught));
      // Offline, a lookup fails on its request or on a missing browser service, never on the number.
      expect(carrierErrorKind(error), `${carrier} ${number}`).not.toBeNull();
      expect(carrierErrorKind(error), `${carrier} ${number}`).not.toBe('invalid_input');
    }
  });
  it('asks China Post about the items other posts send to China, by the destination or the country they are looked up from', () => {
    for (const [carrier, number] of [['japan-post', 'EN123456785JP'], ['royal-mail', 'LT123456785GB'], ['korea-post', 'EB123456785KR'],
      ['australia-post', 'RR123456785AU'], ['usps', 'UA123456785US'], ['dhl', 'CA123456785DE']] as const) {
      const chinaPost = { carrier: 'china-post', number, basis: 'destination' };
      expect(deliveryHandoff(carrier, number, { destination_country: 'CN' }), number).toEqual(chinaPost);
      expect(deliveryHandoff(carrier, number, {}, 'CN'), number).toEqual(chinaPost);
    }
    // China Post's own item, at home or without a destination, is not asked of China Post again.
    expect(deliveryHandoff('china-post', 'RR123456785CN', { destination_country: 'CN' })).toBeNull();
    expect(deliveryHandoff('china-post', 'RR123456785CN', {}, 'CN')).toBeNull();
    expect(deliveryHandoff('china-post', 'RR123456785CN', {}, 'US')?.carrier).toBe('usps');
  });
  it('hands no post a waybill that only takes the S10 layout', () => {
    // Morning Global's waybills passing the check digit.
    for (const number of ['BR123456785MG', 'BS123456785MG', 'PR123456785MG']) {
      expect(deliveryHandoff('morning-global', number, { destination_country: 'CA' }), number).toBeNull();
    }
    expect(deliveryHandoff('morning-global', 'BR123456785MG', {}, 'FR')).toBeNull();
    // M-ONE's parcel in Pošta Srbije's layout, which M-ONE delivers.
    expect(deliveryHandoff('m-one', 'PL123456785RS', { destination_country: 'RS' })).toBeNull();
    expect(deliveryHandoff('m-one', 'PL123456785RS', {}, 'DE')).toBeNull();
    // TTK Europe's parcel in Royal Mail's layout, which China Post delivers under a number of its own.
    expect(deliveryHandoff('ttk-europe', 'TE900000005GB', { destination_country: 'CN' })).toBeNull();
    expect(deliveryHandoff('ttk-europe', 'TE900000005GB', {}, 'CN')).toBeNull();
    // LP Express's own parcels, which Lietuvos paštas delivers or sends on without another post's record.
    for (const number of ['HC123456785LT', 'CH123456785LT', 'CC123456785LT']) {
      expect(deliveryHandoff('lietuvos-pastas', number, { status: 'in_transit' }, 'PL'), number).toBeNull();
    }
    expect(deliveryHandoff('lietuvos-pastas', 'CN123456785LT', { status: 'in_transit' }, 'PL')?.carrier).toBe('poczta-polska');
    expect(deliveryHandoff('aliexpress', 'RR123456785MG', { destination_country: 'CA' }))
      .toEqual({ carrier: 'canada-post', number: 'RR123456785MG', basis: 'destination' });
  });
  it.each([['JP', 'japan-post'], ['FR', 'la-poste']])('hands the post of %s no customs label, which it does not track', (destination_country, post) => {
    expect(deliveryHandoff('aliexpress', 'RA123456785CN', { destination_country }))
      .toEqual({ carrier: post, number: 'RA123456785CN', basis: 'destination' });
    expect(deliveryHandoff('aliexpress', 'UA123456785CN', { destination_country })).toBeNull();
    expect(deliveryHandoff('aliexpress', 'UA123456785CN', { destination_country: 'US' }))
      .toEqual({ carrier: 'usps', number: 'UA123456785CN', basis: 'destination' });
  });
  it('hands La Poste no customs label a reply names it for either', () => {
    expect(deliveryHandoff('spring-gds', 'LOCAL1', { delivery_carrier: 'la-poste', delivery_tracking_number: 'RR123456785NL' })?.carrier).toBe('la-poste');
    expect(deliveryHandoff('spring-gds', 'LOCAL1', { delivery_carrier: 'la-poste', delivery_tracking_number: 'UA123456785NL' })).toBeNull();
  });
  it('hands Algérie Poste EMS and parcels from abroad, the mail its tracker holds', () => {
    expect(deliveryHandoff('emirates-post', 'EE123456785AE', { destination_country: 'DZ' }))
      .toEqual({ carrier: 'algerie-poste', number: 'EE123456785AE', basis: 'destination' });
    expect(deliveryHandoff('emirates-post', 'CP123456785AE', { destination_country: 'DZ' }))
      .toEqual({ carrier: 'algerie-poste', number: 'CP123456785AE', basis: 'destination' });
    expect(deliveryHandoff('emirates-post', 'RR123456785AE', { destination_country: 'Algeria' })).toBeNull();
    expect(deliveryHandoff('japan-post', 'RA123456785JP', {}, 'DZ')).toBeNull();
  });
  it('hands EMS from abroad to Parcelforce, the UK EMS operator, and other mail to Royal Mail', () => {
    expect(deliveryHandoff('japan-post', 'EA123456785JP', { destination_country: 'GB' }))
      .toEqual({ carrier: 'parcelforce', number: 'EA123456785JP', basis: 'destination' });
    expect(deliveryHandoff('japan-post', 'EA123456785JP', {}, 'GB'))
      .toEqual({ carrier: 'parcelforce', number: 'EA123456785JP', basis: 'destination' });
    expect(deliveryHandoff('japan-post', 'RA123456785JP', { destination_country: 'GB' }))
      .toEqual({ carrier: 'royal-mail', number: 'RA123456785JP', basis: 'destination' });
  });
  it('hands mail from abroad to New Zealand to NZ Post', () => {
    expect(deliveryHandoff('japan-post', 'RA123456785JP', {}, 'NZ'))
      .toEqual({ carrier: 'nz-post', number: 'RA123456785JP', basis: 'destination' });
    expect(deliveryHandoff('japan-post', 'EA123456785JP', { destination_country: 'New Zealand' }))
      .toEqual({ carrier: 'nz-post', number: 'EA123456785JP', basis: 'destination' });
  });
  it.each(['LX123456789NL', '1234567890', '3SABC12345678', 'LP00000000000001'])(
    'does not try a national post for a non-postal or invalid reference: %s', (number) => {
      expect(deliveryHandoff('spring-gds', number, { destination_country: 'CH' })).toBeNull();
    },
  );
  it('asks the post of the country a postal item from abroad is looked up from, when nothing names its destination', () => {
    for (const hint of ['FI', ' fi ']) {
      expect(deliveryHandoff('an-post', 'LX123456785IE', { status: 'in_transit' }, hint))
        .toEqual({ carrier: 'posti', number: 'LX123456785IE', basis: 'destination' });
    }
    // Chunghwa Post follows a tracked letter from abroad under the sending post's number.
    expect(deliveryHandoff('lietuvos-pastas', 'LX123456785LT', { status: 'in_transit' }, 'TW'))
      .toEqual({ carrier: 'chunghwa-post', number: 'LX123456785LT', basis: 'destination' });
    expect(deliveryHandoff('lietuvos-pastas', 'UA123456785LT', { status: 'in_transit' }, 'TW')).toBeNull();
    // A reported destination or partner comes first, even one no post answers for.
    expect(deliveryHandoff('an-post', 'LX123456785IE', { destination_country: 'SE' }, 'FI')?.carrier).toBe('postnord');
    expect(deliveryHandoff('an-post', 'LX123456785IE', { destination_country: 'Estonia' })?.carrier).toBe('omniva');
    for (const [destination, post] of [['KG', 'kyrgyz-post'], ['Pakistan', 'pakistan-post'], ['PE', 'serpost'], ['Indonesia', 'pos-indonesia'], ['CO', '4-72'], ['MD', 'posta-moldovei']]) {
      expect(deliveryHandoff('an-post', 'LX123456785IE', { destination_country: destination })).toEqual({ carrier: post, number: 'LX123456785IE', basis: 'destination' });
    }
    expect(deliveryHandoff('an-post', 'LX123456785IE', { destination_country: 'IN' }, 'FI')).toBeNull();
    expect(deliveryHandoff('an-post', 'LX123456785IE', { delivery_carrier: 'usps' }, 'FI')?.carrier).toBe('usps');
    // Not from the issuer's own country, a country no post answers for, a name, or no hint.
    for (const hint of ['IE', 'XX', 'Finland', '', null, undefined]) {
      expect(deliveryHandoff('an-post', 'LX123456785IE', {}, hint), String(hint)).toBeNull();
    }
    // Nor for a number that is no postal item, nor the post the parcel is already filed under.
    expect(deliveryHandoff('la-poste', '1234567890', {}, 'FI')).toBeNull();
    expect(deliveryHandoff('posti', 'LX123456785IE', {}, 'FI')).toBeNull();
  });
  it.each([
    ['an-post', 'CD123456785IE', ['48', '35'], ['5', '48', '35']],
    ['lietuvos-pastas', 'LI123456785LT', ['ACCEPTED'], ['DELIVERY_EXPORTED', 'ACCEPTED']],
    ['slovenska-posta', 'EF123456785SK', ['ULOZZ', 'PODOD'], ['IPS_EMC_THERE', 'PODOD']],
  ])('asks the post where an item of %s is looked up only once its record shows it leave the country', (post, number, home, abroad) => {
    const answer = (codes: readonly string[]) => normalizeCarrierResult({ status: 'in_transit',
      events: codes.map((provider_code) => ({ description: 'Synthetic scan', stage: 'in_transit', provider_code })) });
    expect(deliveryHandoff(post, number, answer(home), 'FR')).toBeNull();
    expect(deliveryHandoff(post, number, answer(abroad), 'FR')).toEqual({ carrier: 'la-poste', number, basis: 'destination' });
    // A country its answer names needs no such scan, and an answer without the post's codes shows nothing either way.
    expect(deliveryHandoff(post, number, { ...answer(home), destination_country: 'FI' }, 'FR')?.carrier).toBe('posti');
    expect(deliveryHandoff(post, number, answer(['InTransit_Other']), 'FR')?.carrier).toBe('la-poste');
    expect(deliveryHandoff(post, number, {}, 'FR')?.carrier).toBe('la-poste');
  });
  it('asks no post about an item a courier abroad delivers, nor about a label not posted yet', () => {
    const relayed = normalizeCarrierResult({ status: 'in_transit', events: ['67', '49', '5', '48'].map((provider_code) => (
      { description: 'Synthetic scan', stage: 'in_transit', provider_code })) });
    expect(deliveryHandoff('an-post', 'CP123456785IE', relayed, 'FR')).toBeNull();
    // Slovenská pošta's answer for one: no scan, its state alone.
    expect(deliveryHandoff('slovenska-posta', 'EF123456785SK', { status: 'pending', provider_code: 'not_found_assigned', events: [] }, 'FR')).toBeNull();
  });
  it('leaves a post\'s domestic item with it, wherever it is looked up from', () => {
    for (const [post, number, hint] of [['ctt', 'DW123456785PT', 'GB'], ['correios-br', 'AP123456785BR', 'US'],
      ['elta', 'PW123456785GR', 'RO'], ['royal-mail', 'IG123456785GB', 'US']] as const) {
      expect(deliveryHandoff(post, number, { status: 'in_transit' }, hint), number).toBeNull();
    }
    // Its answer can still say the item leaves the country, and its international items are asked about.
    expect(deliveryHandoff('ctt', 'DW123456785PT', { destination_country: 'GB' })?.carrier).toBe('royal-mail');
    expect(deliveryHandoff('ctt', 'RR123456785PT', { status: 'in_transit' }, 'GB')?.carrier).toBe('royal-mail');
    expect(deliveryHandoff('ctt', 'HH123456785PT', { status: 'in_transit' }, 'GB')?.carrier).toBe('royal-mail');
    // Asendia's items carry the sending country's code under letters of its own and go abroad.
    expect(deliveryHandoff('asendia', 'AS123456785US', { status: 'in_transit' }, 'GB')?.carrier).toBe('royal-mail');
  });
  it('asks the lookup country\'s post about a Deutsche Post item DHL holds no scan for', () => {
    // DHL's answer for an item Deutsche Post does not scan: no history, no destination.
    const unscanned: CarrierResult = { status: 'unknown', last_update: null, expected_delivery: null, events: [] };
    expect(detectCarrierMatch('UL999999987DE')).toMatchObject({ carrier: 'dhl', confidence: 'high' });
    expect(deliveryHandoff('dhl', 'UL999999987DE', unscanned, 'CH'))
      .toEqual({ carrier: 'swiss-post', number: 'UL999999987DE', basis: 'destination' });
    for (const hint of ['DE', null]) expect(deliveryHandoff('dhl', 'UL999999987DE', unscanned, hint), String(hint)).toBeNull();
  });

  it('leaves Chronopost the codes, French items and EMS it delivers itself', () => {
    for (const number of ['XW999999987TS', 'NP123456785JB', 'XY123456785DE', 'CW123456785FR', 'EE123456785CN']) {
      expect(deliveryHandoff('chronopost', number, { destination_country: 'FR' }, 'FR'), number).toBeNull();
      expect(deliveryHandoff('chronopost', number, {}, 'FR'), number).toBeNull();
    }
    expect(deliveryHandoff('chronopost', 'RR123456785TW', { destination_country: 'FI' }))
      .toEqual({ carrier: 'posti', number: 'RR123456785TW', basis: 'destination' });
  });

  it('uses the destination instead of treating a postal reference’s issuer as its delivery operator', () => {
    expect(deliveryHandoff('aliexpress', 'LP00000000000001', {
      destination_country_name: 'Finland', delivery_tracking_number: 'RA999999987CH',
    })).toEqual({ carrier: 'posti', number: 'RA999999987CH', basis: 'destination' });
    expect(deliveryHandoff('spring-gds', 'LX999999987NL', { destination_country: 'NL' })).toBeNull();
  });
  it('uses the reported operator even when the destination also has another carrier', () => {
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { destination_country: 'FI', delivery_carrier: 'ups' }))
      .toEqual({ carrier: 'ups', number: 'CW123456785FR', basis: 'partner' });
    expect(deliveryHandoff('spring-gds', 'LX999999987NL', {
      destination_country: 'FI', last_status_text: 'Delivery partner: https://www.post.ch/',
    })).toEqual({ carrier: 'swiss-post', number: 'LX999999987NL', basis: 'partner' });
  });
  it.each([
    ['RA999999987CH', 'swiss-post'], ['1Z1234567890123454', 'ups'], ['CW123456785FR', 'la-poste'],
  ])('preserves an independently reported reference and proposes its catalog carrier: %s', (reference, carrier) => {
    const result = normalizeCarrierResult({ status: 'in_transit', delivery_tracking_number: reference });
    expect(result.delivery_tracking_number).toBe(reference);
    expect(result.delivery_carrier).toBeUndefined();
    expect(deliveryHandoff('aliexpress', 'LP00000000000001', result)).toEqual({ carrier, number: reference, basis: 'reference' });
  });
  it.each(['LOCAL12345', '1234567890', 'RA123456789CH', 'bad?number'])('does not guess from an unrecognized, ambiguous or invalid reference: %s', (reference) => {
    expect(deliveryHandoff('aliexpress', 'LP00000000000001', { delivery_tracking_number: reference })).toBeNull();
  });
  it('lets a reported partner take precedence over number detection', () => {
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { delivery_tracking_number: 'RA999999987CH', delivery_carrier: 'posti' }))
      .toEqual({ carrier: 'posti', number: 'RA999999987CH', basis: 'partner' });
  });
  it('limits the historical Swiss probe to its known route and respects a different destination', () => {
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', {})).toEqual({ carrier: 'swiss-post', number: 'LX123456785CH', basis: 'reference' });
    for (const number of ['LX123456789CH', 'LX999999987NL', 'LP00000000000001']) {
      expect(deliveryHandoff('aliexpress', number, {})).toBeNull();
    }
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { destination_country: 'FI' }))
      .toEqual({ carrier: 'posti', number: 'LX123456785CH', basis: 'destination' });
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { destination_country_name: 'Finland' }))
      .toEqual({ carrier: 'posti', number: 'LX123456785CH', basis: 'destination' });
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { delivery_carrier: 'postnord' }))
      .toEqual({ carrier: 'postnord', number: 'LX123456785CH', basis: 'partner' });
  });
  it('ignores malformed persisted hints without throwing during origin recovery', () => {
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { delivery_tracking_number: 123 } as unknown as CarrierResult)).toBeNull();
    expect(deliveryHandoff('aliexpress', 'LX123456785CH', { destination_country: 123 } as unknown as CarrierResult))
      .toEqual({ carrier: 'swiss-post', number: 'LX123456785CH', basis: 'reference' });
  });
  it('requires a dedicated adapter and never borrows another carrier’s credentials', () => {
    for (const delivery_carrier of ['dpd', 'amazon-logistics', 'not-a-carrier', 'la-poste']) {
      expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier, destination_country: 'FI' })).toBeNull();
    }
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier: 'posti', delivery_tracking_number: 'bad?number' })).toBeNull();
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier: 'bpost' }))
      .toEqual({ carrier: 'bpost', number: 'CW123456785FR', basis: 'partner' });
  });
});

describe('an origin that follows the parcel under its delivery carrier\'s number', () => {
  // AliExpress shows the buyer SDA's waybill, so Cainiao and Poste Italiane know the same number.
  const waybill = '000D99999980F';

  it('proposes the carrier of the destination country that issues the number', () => {
    expect(followsPartnerNumbers('aliexpress')).toBe(true);
    for (const destination of [{ destination_country_name: 'Italy' }, { destination_country: 'IT' }]) {
      expect(deliveryHandoff('aliexpress', waybill, normalizeCarrierResult({ status: 'in_transit', ...destination })))
        .toEqual({ carrier: 'poste-italiane', number: waybill, basis: 'reference' });
    }
  });
  it('proposes nobody without that destination', () => {
    for (const destination of [{}, { destination_country_name: 'France' }, { destination_country: 'CH' }]) {
      expect(deliveryHandoff('aliexpress', waybill, destination)).toBeNull();
    }
  });
  it('proposes nobody for a shape the origin is not known to show', () => {
    // Other SDA shapes fit Poste Italiane alone, and a Cainiao number fits no Italian carrier.
    for (const number of ['990001A000001', '3C9900A000001', 'LP00000000000001']) {
      expect(deliveryHandoff('aliexpress', number, { destination_country: 'IT' })).toBeNull();
    }
  });
  it('proposes Meest for the waybills it registers for Ukraine', () => {
    // Cainiao follows these from its sorting center in China while Meest registers them for delivery.
    const waybill = 'MGRAE8000000053YQ';
    expect(deliveryHandoff('aliexpress', waybill, { destination_country_name: 'Ukraine' }))
      .toEqual({ carrier: 'meest', number: waybill, basis: 'reference' });
    expect(deliveryHandoff('aliexpress', waybill, { destination_country: 'PL' })).toBeNull();
  });
  it('proposes JiaYou for its Canadian references', () => {
    // Cainiao follows these from Yiwu; JiaYou's tracker follows them to UniUni's delivery in Canada.
    const reference = 'JY99CAA0D999990001';
    for (const destination of [{ destination_country_name: 'Canada' }, { destination_country: 'CA' }]) {
      expect(deliveryHandoff('aliexpress', reference, destination))
        .toEqual({ carrier: 'jiayou', number: reference, basis: 'reference' });
    }
    expect(deliveryHandoff('aliexpress', reference, { destination_country: 'US' })).toBeNull();
    // JiaYou names UniUni as the delivering carrier, which takes the parcel under the same reference.
    expect(deliveryHandoff('jiayou', reference, { delivery_carrier: 'uniuni' }))
      .toEqual({ carrier: 'uniuni', number: reference, basis: 'partner' });
    // JiaYou's references name it, with Cainiao before it.
    expect(detectCarrierMatch('JY99CAA0U999990001')).toMatchObject({ carrier: 'jiayou', confidence: 'high', origins: ['aliexpress'] });
    expect(detectCarrierMatch('GV99CAA0D999990001').candidates).toEqual(['jiayou']);
  });
  it('proposes the carrier that alone issues the number, where it delivers', () => {
    // Cainiao also follows Ecoscooting's Portuguese references before Ecoscooting has the parcel.
    const reference = 'CNPRT00000001234000000001';
    for (const destination of [{ destination_country_name: 'Portugal' }, { destination_country: 'ES' }]) {
      expect(deliveryHandoff('aliexpress', reference, destination))
        .toEqual({ carrier: 'ecoscooting', number: reference, basis: 'reference' });
    }
    for (const destination of [{}, { destination_country_name: 'France' }]) {
      expect(deliveryHandoff('aliexpress', reference, destination)).toBeNull();
    }
    expect(deliveryHandoff('aliexpress', 'DOFR9999999999980HD', { destination_country: 'FR' })).toBeNull();
  });
  it('proposes the carrier the number names where it delivers from a home elsewhere', () => {
    // InPost's plate of its network in the United Kingdom: Cainiao tells its first scans there, InPost the rest of the last mile.
    const plate = 'JJD0002299999999901';
    expect(detectCarrierMatch(plate)).toMatchObject({ confidence: 'low', preferred: ['inpost'] });
    for (const destination of [{ destination_country_name: 'United Kingdom' }, { destination_country: 'GB' }]) {
      expect(deliveryHandoff('aliexpress', plate, destination)).toEqual({ carrier: 'inpost', number: plate, basis: 'reference' });
    }
    for (const destination of [{}, { destination_country: 'FR' }]) expect(deliveryHandoff('aliexpress', plate, destination)).toBeNull();
  });
  it('hands an SDA waybill Sengi Express carried to Italy on to Poste Italiane', () => {
    const sda = '000C99999980F';
    expect(followsPartnerNumbers('sengi-express')).toBe(true);
    expect(deliveryHandoff('sengi-express', sda, { destination_country: 'IT' }))
      .toEqual({ carrier: 'poste-italiane', number: sda, basis: 'reference' });
    expect(deliveryHandoff('sengi-express', sda, { destination_country: 'MT' })).toBeNull();
    // Its own numbers for Malta fit no other carrier.
    expect(deliveryHandoff('sengi-express', 'ABCDE000000000MT', { destination_country: 'IT' })).toBeNull();
  });
  it('leaves carriers that track only their own numbers alone', () => {
    for (const carrier of ['poste-italiane', 'four-px', 'la-poste']) {
      expect(followsPartnerNumbers(carrier)).toBe(false);
      expect(deliveryHandoff(carrier, waybill, { destination_country: 'IT' })).toBeNull();
    }
  });
  it('keeps a partner or a second reference the origin names', () => {
    expect(deliveryHandoff('aliexpress', waybill, { destination_country: 'IT', delivery_carrier: 'ups' }))
      .toEqual({ carrier: 'ups', number: waybill, basis: 'partner' });
    expect(deliveryHandoff('aliexpress', waybill, { destination_country: 'IT', delivery_tracking_number: '1Z1234567890123454' }))
      .toEqual({ carrier: 'ups', number: '1Z1234567890123454', basis: 'reference' });
  });
});

describe('a label around one of Poste Italiane\'s parcel codes', () => {
  // Vinted Go and Cainiao follow a parcel for Italy under three letters and Poste's code.
  const labels = [['vinted-go', 'ABC1UW2DEFGHI34J', '1UW2DEFGHI34J'], ['vinted-go', 'FMP1UW2ABCDEFGHI', '1UW2ABCDEFGHI'],
    ['aliexpress', 'RTZ5P00D99999980', '5P00D99999980'], ['aliexpress', 'FMP5P00D99999980', '5P00D99999980'],
    ['aliexpress', 'APT5P00D99999980', '5P00D99999980']] as const;

  it('asks Poste Italiane about the code alone, whoever follows the label and wherever it says the parcel goes', () => {
    for (const [carrier, label, code] of labels) {
      for (const result of [{}, { destination_country: 'IT' }, normalizeCarrierResult({ status: 'in_transit', destination_country_name: 'Italy' })]) {
        expect(deliveryHandoff(carrier, label, result)).toEqual({ carrier: 'poste-italiane', number: code, basis: 'reference' });
      }
      expect(hasDirectHandoffAdapter('poste-italiane', code)).toBe(true);
      expect(hasDirectHandoffAdapter('poste-italiane', label)).toBe(false);
    }
  });
  it('reads the code from a label the origin names as the delivery number', () => {
    expect(deliveryHandoff('aliexpress', 'LP00000000000001', { delivery_tracking_number: 'RTZ5P00D99999980' }))
      .toEqual({ carrier: 'poste-italiane', number: '5P00D99999980', basis: 'reference' });
    expect(deliveryHandoff('vinted-go', 'ABC1UW2DEFGHI34J', { delivery_carrier: 'poste-italiane' }))
      .toEqual({ carrier: 'poste-italiane', number: '1UW2DEFGHI34J', basis: 'partner' });
  });
  it('leaves another partner the origin names, and Poste\'s own lookups', () => {
    expect(deliveryHandoff('vinted-go', 'ABC1UW2DEFGHI34J', { delivery_carrier: 'ups', delivery_tracking_number: '1Z1234567890123454' }))
      .toEqual({ carrier: 'ups', number: '1Z1234567890123454', basis: 'partner' });
    expect(deliveryHandoff('aliexpress', 'RTZ5P00D99999980', { destination_country: 'IT', delivery_carrier: 'ups' }))
      .toEqual({ carrier: 'ups', number: 'RTZ5P00D99999980', basis: 'partner' });
    expect(deliveryHandoff('poste-italiane', 'ABC1UW2DEFGHI34J', {})).toBeNull();
  });
  it('proposes nobody for another layout', () => {
    // Other characters where Poste's codes start, a label a character short or long, and the bare code.
    for (const number of ['ABC1UX2DEFGHI34J', 'ABC5Q00D99999980', 'AB11UW2DEFGHI34J', 'ABC1UW2DEFGHI34', 'ABCD1UW2DEFGHI34J', '1UW2DEFGHI34J',
      'VGS99999999999980', '1799999999999980']) {
      expect(deliveryHandoff('vinted-go', number, {})).toBeNull();
    }
  });
});

describe('delivery partners named without their number', () => {
  it('asks Skroutz Last Mile only about a number of its own shape', () => {
    // ACS names it for a parcel it hands over, by ACS's own ten digits.
    expect(deliveryHandoff('acs-courier', '0000000001', { delivery_carrier: 'skroutz-last-mile' })).toBeNull();
    expect(hasDirectHandoffAdapter('skroutz-last-mile', '0000000000001')).toBe(true);
  });
  it('asks no courier about Melhor Envio\'s own code, whose tracker relays the courier\'s scans', () => {
    for (const courier of ['jadlog', 'loggi', 'correios-br']) {
      expect(deliveryHandoff('melhor-envio', 'ME26QK7XZM1BR', { delivery_carrier: courier }), courier).toBeNull();
    }
  });
});

describe('delivery partners with an optional input', () => {
  it('asks PostNL, whose postcode is optional, about the postal items other posts send to the Netherlands', () => {
    for (const [carrier, number] of [['singapore-post', 'LX123456785SG'], ['royal-mail', 'RR123456785GB'], ['swiss-post', 'CP123456785CH'],
      ['austrian-post', 'EE123456785AT'], ['la-poste', 'CW123456785FR'], ['usps', 'LZ123456785US'], ['dhl', 'LX123456785DE']] as const) {
      const postnl = { carrier: 'spring-gds', number, basis: 'destination' };
      for (const destination of [{ destination_country: 'NL' }, { destination_country_name: 'Netherlands' }]) {
        expect(deliveryHandoff(carrier, number, destination), number).toEqual(postnl);
      }
      expect(deliveryHandoff(carrier, number, {}, 'NL'), number).toEqual(postnl);
      expect(deliveryHandoff(carrier, number, { delivery_carrier: 'spring-gds' }), number).toEqual({ ...postnl, basis: 'partner' });
    }
    // Neither a number that fails the check digit, nor PostNL's own item.
    expect(deliveryHandoff('royal-mail', 'RR123456780GB', { destination_country: 'NL' })).toBeNull();
    expect(deliveryHandoff('spring-gds', 'RR123456785NL', { destination_country: 'NL' })).toBeNull();
  });

  it('proposes every country\'s post for a registered item from abroad, whatever its catalog entry asks for', () => {
    const posts = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
      .flatMap((country) => { const post = nationalPostCandidate(country); return post ? [[country, post] as const] : []; });
    expect(posts.length).toBeGreaterThan(60);
    // Algérie Poste's tracker holds other posts' EMS items and parcels, not their registered mail.
    const left = posts.filter(([country, post]) => AUTOMATIC_CARRIER_IDS.has(post)
      && deliveryHandoff('aliexpress', country === 'SG' ? 'RR123456785CN' : 'RR123456785SG', { destination_country: country })?.carrier !== post);
    expect(left.map(([, post]) => post)).toEqual(['algerie-poste']);
  });

  it('hands DPD only a reference of its own shape, and never its postcode', () => {
    expect(hasDirectHandoffAdapter('dpd', '06080000000002')).toBe(true);
    expect(hasDirectHandoffAdapter('dpd', 'CW123456785FR')).toBe(false);
    // A required postcode still rules a partner out.
    expect(hasDirectHandoffAdapter('gls-ch', '123456789012')).toBe(false);
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier: 'dpd', delivery_tracking_number: '06080000000002' }))
      .toEqual({ carrier: 'dpd', number: '06080000000002', basis: 'partner' });
    // Without its own number the partner would be asked about the postal one.
    expect(deliveryHandoff('la-poste', 'CW123456785FR', { delivery_carrier: 'dpd' })).toBeNull();
  });

  it('asks Colis Privé only with its own number and the postcode after it, which a partner never names', () => {
    expect(hasDirectHandoffAdapter('colis-prive', 'AB999999999975012')).toBe(true);
    for (const number of ['AB9999999999', 'SWECN999999999901YQ', 'CW123456785FR']) expect(hasDirectHandoffAdapter('colis-prive', number)).toBe(false);
    expect(deliveryHandoff('shouwu', 'SWECN999999999901YQ', { delivery_carrier: 'colis-prive', destination_country: 'FR' }, 'FR')).toBeNull();
  });
});

describe('a reference several carriers could have issued', () => {
  // iMile's dated waybill, named by a forwarder that says where the parcel goes and not who delivers it.
  const waybill = '6121226000001';

  it('asks the only one that delivers where the parcel goes', () => {
    expect(detectCarrierMatch(waybill)).toMatchObject({ confidence: 'low' });
    for (const [country, reference, carrier] of [['DE', waybill, 'imile'], ['AT', waybill, 'imile'], ['ES', waybill, 'imile'], ['HU', waybill, 'imile'],
      ['CA', 'EM0000000000000001CA', 'emile'], ['PL', '520000000000000000000001', 'inpost'], ['GB', 'JJD0000000000000001', 'inpost'],
      ['CA', 'CRIN00000000000001', 'intelcom'], ['CH', '06080000000002', 'dpd'],
      ['EE', '05600000000001', 'dpd-group'], ['SK', '06500000000001', 'dpd-group']] as const) {
      expect(deliveryHandoff('js-express', 'JSE0000000001', { delivery_tracking_number: reference, destination_country: country }))
        .toEqual({ carrier, number: reference, basis: 'reference' });
    }
    expect(deliveryHandoff('js-express', 'JSE0000000001', normalizeCarrierResult({ status: 'in_transit',
      delivery_tracking_number: waybill, destination_country_name: 'Germany' }))).toEqual({ carrier: 'imile', number: waybill, basis: 'reference' });
  });
  it('takes the country the parcel is looked up from when the origin names none', () => {
    const result = { delivery_tracking_number: waybill };
    expect(deliveryHandoff('js-express', 'JSE0000000001', result)).toBeNull();
    expect(deliveryHandoff('js-express', 'JSE0000000001', result, 'de')).toEqual({ carrier: 'imile', number: waybill, basis: 'reference' });
    expect(deliveryHandoff('js-express', 'JSE0000000001', { ...result, destination_country: 'FR' }, 'DE')).toBeNull();
    // The origin's own country is where the parcel comes from, not where it goes.
    expect(deliveryHandoff('js-express', 'JSE0000000001', { ...result, destination_country: 'CN' })).not.toBeNull();
    expect(deliveryHandoff('js-express', 'JSE0000000001', result, 'CN')).toBeNull();
  });
  it('asks nobody where none delivers, about a short run of digits, or the origin about its own number', () => {
    const handoff = (delivery_tracking_number: string, destination_country: string, origin = 'js-express') =>
      deliveryHandoff(origin, 'JSE0000000001', { delivery_tracking_number, destination_country });
    expect(handoff(waybill, 'JP')).toBeNull();
    expect(detectCarrierMatch('00000000001').candidates).toContain('gls-at');
    expect(handoff('00000000001', 'AT')).toBeNull();
    expect(handoff('000000000001', 'IT')).toBeNull();
    expect(handoff(waybill, 'DE', 'imile')).toBeNull();
  });
  it('asks the one number evidence backs when several deliver there, and nobody when it backs none', () => {
    const local = (number: string) => detectCarrierMatch(number).candidates
      .filter((id) => CARRIER_DEFINITIONS[id]?.countries?.includes('GB') && hasDirectHandoffAdapter(id, number)).sort();
    const handoff = (number: string) => deliveryHandoff('js-express', 'JSE0000000001', { delivery_tracking_number: number, destination_country: 'GB' });
    // DPD UK's own range and DHL eCommerce UK's, then fourteen digits either could print.
    for (const [number, carrier] of [['15500000000001', 'dpd-uk'], ['60120000000001', 'dhl-ecommerce-uk'], ['36000000000001', null]] as const) {
      expect(local(number)).toEqual(['dhl-ecommerce-uk', 'dpd-uk']);
      expect(handoff(number)).toEqual(carrier && { carrier, number, basis: 'reference' });
    }
  });
  it('asks the post of an overseas territory about a reference it could have issued', () => {
    for (const country of ['US', 'PR', 'GU']) {
      expect(deliveryHandoff('yunexpress', 'YT2300000000000000', { delivery_tracking_number: '9261290336128704042634', destination_country: country }))
        .toMatchObject({ carrier: 'usps', basis: 'reference' });
    }
    expect(deliveryHandoff('yunexpress', 'YT2300000000000000', { delivery_tracking_number: '9261290336128704042634', destination_country: 'FR' })).toBeNull();
  });

  it('asks the one at home there when several deliver and number evidence backs none', () => {
    // SDA's waybill, which Sengi Express also follows to Italy from China.
    expect(deliveryHandoff('js-express', 'JSE0000000001', { delivery_tracking_number: '9C0000J000001', destination_country: 'IT' }))
      .toEqual({ carrier: 'poste-italiane', number: '9C0000J000001', basis: 'reference' });
    // iMile's Australian waybills name it before Direct Freight Express, which numbers its consignments in thirteen digits too.
    for (const [number, carrier] of [['3780000000001', 'imile'], ['3430000000001', 'direct-freight-express']] as const) {
      expect(deliveryHandoff('js-express', 'JSE0000000001', { delivery_tracking_number: number, destination_country: 'AU' }))
        .toEqual({ carrier, number, basis: 'reference' });
    }
  });
  it('asks Freightways Global about the labels it imports for Post Haste, which knows them only on arrival', () => {
    const handoff = (delivery_tracking_number: string, destination_country: string) =>
      deliveryHandoff('js-express', 'JSE0000000001', { delivery_tracking_number, destination_country });
    expect(handoff('PHC000000001', 'NZ')).toEqual({ carrier: 'freightways-global', number: 'PHC000000001', basis: 'reference' });
    expect(handoff('PHC000000001', 'CA')?.carrier).not.toBe('freightways-global');
  });
  it('leaves a partner the origin names', () => {
    expect(deliveryHandoff('js-express', 'JSE0000000001', { delivery_carrier: 'gofo', delivery_tracking_number: waybill, destination_country: 'DE' }))
      .toEqual({ carrier: 'gofo', number: waybill, basis: 'partner' });
  });
});

describe('delivery partners that look up only their own references', () => {
  it('asks Poste Italiane about its own numbers, the partner plates it takes over and S10 items from abroad', async () => {
    const clock = fakeBudgetClock();
    // DHL names Poste Italiane for parcels bound for Italy, under DHL's own postal number.
    expect(deliveryHandoff('dhl', 'LF999999987DE', { destination_country: 'IT', delivery_carrier: 'poste-italiane' }))
      .toEqual({ carrier: 'poste-italiane', number: 'LF999999987DE', basis: 'partner' });
    expect(deliveryHandoff('dhl', 'LF123456780DE', { destination_country: 'IT', delivery_carrier: 'poste-italiane' })).toBeNull();
    const plate = 'JJD000000000000000000001';
    expect(deliveryHandoff('ppl', plate, { destination_country: 'IT', delivery_carrier: 'poste-italiane' }))
      .toEqual({ carrier: 'poste-italiane', number: plate, basis: 'partner' });
    expect(hasDirectHandoffAdapter('poste-italiane', '990001A000001')).toBe(true);
    // The check mirrors the adapter, which refuses any other reference before a request.
    for (const number of ['LF123456790DE', '1Z1234567890123454']) expect(hasDirectHandoffAdapter('poste-italiane', number)).toBe(false);
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const outcome = (number: string) => clock.settle((async () => registry.for('poste-italiane')!.track({ number, postcode: null }, { budgetMs: 2_000 }))()
      .then(() => null, (caught: unknown) => carrierErrorKind(caught)));
    for (const number of ['LF123456790DE', '1Z1234567890123454']) expect(await outcome(number)).toBe('invalid_input');
    expect(fetcher).not.toHaveBeenCalled();
    for (const number of [plate, '990001A000001', 'LF123456799DE']) expect(await outcome(number)).not.toBe('invalid_input');
    expect(fetcher).toHaveBeenCalled();
  });

  it('asks the network that issued a JJD plate DHL Paket holds no record of, for a parcel filed under DHL', () => {
    const plates = { 'dhl-ecommerce-es': ['JJD00006112345678901234', 'JJD00026812345678901234', 'JJD00026912345678901234',
      'JJD00036812345678901234'], 'dhl-ecommerce-nl': ['JJD00009005912345678901', 'JJD0000900601234567890123'] } as const;
    for (const [carrier, numbers] of Object.entries(plates)) {
      for (const number of numbers) {
        for (const result of [{}, { status: 'in_transit', destination_country: 'ES' }] as CarrierResult[]) {
          expect(deliveryHandoff('dhl', number, result)).toEqual({ carrier, number, basis: 'reference' });
        }
        expect(hasDirectHandoffAdapter(carrier, number)).toBe(true);
        // Only DHL Paket lacks their record; a partner or a second reference DHL names still wins.
        expect(deliveryHandoff('dhl', number, { delivery_carrier: 'poste-italiane' })).toBeNull();
        expect(deliveryHandoff('dhl', number, { delivery_tracking_number: '1Z1234567890123454' }))
          .toEqual({ carrier: 'ups', number: '1Z1234567890123454', basis: 'reference' });
        expect(deliveryHandoff('dhl-express', number, {})).toBeNull();
      }
    }
    // DHL Paket's own plates, other networks' look-alikes and DHL Express pieces, whose last-mile scans DHL Paket shows, stay.
    for (const number of ['JJD149150012345678901', 'JJD000390012345678901', 'JJD00026712345678901234', 'JJD000268123456789012345',
      'JJD014600012345678901']) expect(deliveryHandoff('dhl', number, {})).toBeNull();
  });

  it('asks the DHL parcel network a tracking service names for a parcel DHL Paket does not know', () => {
    const plate = 'JJD000030000000000000000001';
    const named = (number: string, reported_carriers: string[], more: Partial<CarrierResult> = {}) =>
      deliveryHandoff('dhl', number, { status: 'in_transit', reported_carriers, ...more });
    // The service's list also holds the carriers it asked in vain.
    expect(named(plate, ['DHL Parcel Netherlands', 'Landmark Global', 'Deutsche Post - DHL Paket', 'Cainiao']))
      .toEqual({ carrier: 'dhl-ecommerce-nl', number: plate, basis: 'partner' });
    expect(named(plate, ['DHL Poland', 'DHL Express'])).toEqual({ carrier: 'dhl-ecommerce-pl', number: plate, basis: 'partner' });
    // Webtrack follows the item to Germany, whose own post is the DHL that does not know it.
    expect(named('UR999999987DE', ['DHL eCommerce'], { destination_country: 'DE' }))
      .toEqual({ carrier: 'dhl-ecommerce', number: 'UR999999987DE', basis: 'partner' });
    // DHL Paket or DHL Express alone, two networks, a partner DHL names, and other carriers' parcels change nothing.
    expect(named(plate, ['Deutsche Post - DHL Paket', 'DHL Express'])).toBeNull();
    expect(named(plate, ['DHL Poland', 'DHL Parcel Netherlands'])).toBeNull();
    expect(named(plate, ['DHL Poland'], { delivery_carrier: 'dhl-ecommerce-es' })).toMatchObject({ carrier: 'dhl-ecommerce-es' });
    expect(deliveryHandoff('dhl-express', plate, { reported_carriers: ['DHL Poland'] })).toBeNull();
  });

  it('asks no one about DHL’s parcel for Bulgaria until its scans name who delivers', () => {
    expect(deliveryHandoff('dhl', 'CX123456785DE', { destination_country: 'BG' })).toBeNull();
    // A Bulgarian parcel of another post, and DHL's own letter mail, still go to Bulgarian Posts.
    for (const [carrier, number] of [['la-poste', 'CW123456785FR'], ['dhl', 'LX123456785DE']] as const) {
      expect(deliveryHandoff(carrier, number, { destination_country: 'BG' }), number).toMatchObject({ carrier: 'bulgarian-posts', number });
    }
  });

  it('asks DHL Express only about its waybills and pieces, never about DHL Paket’s postal number', async () => {
    expect(deliveryHandoff('dhl', 'CX123456785DE', { delivery_carrier: 'dhl-express' })).toBeNull();
    expect(deliveryHandoff('dhl', 'CX123456785DE', { delivery_carrier: 'dhl-express', delivery_tracking_number: '1234567891' }))
      .toEqual({ carrier: 'dhl-express', number: '1234567891', basis: 'partner' });
    for (const piece of ['JD014600000000000001', 'JJD014600000000000001', 'JD014600000000000001J']) expect(hasDirectHandoffAdapter('dhl-express', piece)).toBe(true);
    for (const number of ['1234567890', 'CX123456785DE']) expect(hasDirectHandoffAdapter('dhl-express', number)).toBe(false);
    // The check mirrors the adapter, which refuses any other reference before a request.
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const error = await (async () => registry.for('dhl-express')!.track({ number: 'CX123456785DE', postcode: null }, { budgetMs: 2_000 }))()
      .catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('invalid_input');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('asks Blue Dart only about its eleven-digit waybills', async () => {
    expect(deliveryHandoff('icc-worldwide', '12345678901', { delivery_carrier: 'blue-dart', delivery_tracking_number: '69000000011' }))
      .toEqual({ carrier: 'blue-dart', number: '69000000011', basis: 'partner' });
    expect(deliveryHandoff('icc-worldwide', '12345678901', { delivery_carrier: 'blue-dart', delivery_tracking_number: 'SYNTH1234' })).toBeNull();
    // The check mirrors the adapter, which refuses any other reference before a request.
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const error = await (async () => registry.for('blue-dart')!.track({ number: 'SYNTH1234', postcode: null }, { budgetMs: 2_000 }))()
      .catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('invalid_input');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('asks ACS only about its ten-digit vouchers and Correos de Chile only about its own numbers', async () => {
    expect(deliveryHandoff('dpd-ro', '80000000002', { delivery_carrier: 'acs-courier', delivery_tracking_number: '9900000001' }))
      .toEqual({ carrier: 'acs-courier', number: '9900000001', basis: 'partner' });
    expect(deliveryHandoff('dpd-ro', '80000000002', { delivery_carrier: 'acs-courier', delivery_tracking_number: 'SYNTH1234' })).toBeNull();
    expect(deliveryHandoff('aliexpress', 'LX123456785CN', { destination_country: 'CL', delivery_carrier: 'correos-chile' })).toBeNull();
    for (const number of ['1234567890123', 'RR123456785CL']) expect(hasDirectHandoffAdapter('correos-chile', number)).toBe(true);
    // The check mirrors the adapters, which refuse any other reference before a request.
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const outcome = (carrier: string, number: string) => (async () => registry.for(carrier)!.track({ number, postcode: null }, { budgetMs: 2_000 }))()
      .then(() => null, (caught: unknown) => carrierErrorKind(caught));
    expect(await outcome('acs-courier', 'SYNTH1234')).toBe('invalid_input');
    for (const number of ['LX123456785CN', 'RR123456780CL']) expect(await outcome('correos-chile', number)).toBe('invalid_input');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('asks FAN Courier about its AWBs and the EURODIS barcode of a parcel the network hands it', async () => {
    const barcode = '000000000000000000000017';
    expect(deliveryHandoff('austrian-post', '1000000000000000000003', { delivery_carrier: 'fan-courier', delivery_tracking_number: barcode }))
      .toEqual({ carrier: 'fan-courier', number: barcode, basis: 'partner' });
    for (const number of ['4000000000010', barcode]) expect(hasDirectHandoffAdapter('fan-courier', number)).toBe(true);
    for (const number of ['10000000000000000000000', '1000000000000000000003']) expect(hasDirectHandoffAdapter('fan-courier', number)).toBe(false);
    // The check mirrors the adapter, which refuses any other reference before a request.
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    const registry = new AdapterRegistry(REGISTRY, { fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const error = await (async () => registry.for('fan-courier')!.track({ number: '1000000000000000000003', postcode: null }, { budgetMs: 2_000 }))()
      .catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('invalid_input');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('a partner number another tracker also knows', () => {
  // Synthetic: an Evri barcode, and a number Paack gives a parcel from Evri International.
  const barcode = 'H000000000000001';
  const paack = 'PK000000000000000001';
  it('belongs to the partner: detection offers Paack alone, so recognition asks nobody', () => {
    expect(detectCarrierMatch(paack)).toMatchObject({ carrier: 'paack', confidence: 'high' });
    expect(recognitionAskedCarriers(paack)).toEqual([]);
    expect(partnerNumberOwner('evri', paack)).toBe('paack');
    expect(partnerNumberOwner('evri', barcode)).toBeUndefined();
    // Only a tracker known to answer its partners' numbers gives them up.
    expect(partnerNumberOwner('aliexpress', paack)).toBeUndefined();
  });
  it('hands the Paack number to Paack, which needs no postcode for it', () => {
    expect(requiredRequirements('paack', paack)).toEqual([]);
    expect(hasDirectHandoffAdapter('paack', paack)).toBe(true);
    expect(deliveryHandoff('evri', barcode, { delivery_carrier: 'paack', delivery_tracking_number: paack }))
      .toEqual({ carrier: 'paack', number: paack, basis: 'partner' });
    // Paack's other numbers have no shape of their own and are never asked about the Evri barcode.
    expect(hasDirectHandoffAdapter('paack', 'PAACK12345')).toBe(false);
    expect(deliveryHandoff('evri', barcode, { delivery_carrier: 'paack' })).toBeNull();
  });
});

describe('partner link handoff candidates', () => {
  it('uses a provider-supplied delivery reference', () => {
    expect(deliveryHandoff('gls-de', '123459999981', {
      delivery_carrier: 'swiss-post', delivery_tracking_number: '12345678901',
    })).toEqual({ carrier: 'swiss-post', number: '12345678901', basis: 'partner' });
  });
  it.each([
    ['aliexpress', 'https://service.post.ch/ekp-web/ui/list', 'swiss-post'],
    ['dhl', 'https://www.posti.fi/en/tracking', 'posti'],
    ['la-poste', 'https://tools.usps.com/go/TrackConfirmAction', 'usps'],
    ['aliexpress', 'https://tracking.postnord.com/en/', 'postnord'],
  ])('uses the catalog to resolve %s partner link %s', (carrier, url, target) => {
    expect(deliveryHandoff(carrier, 'OTHER12345', {
      events: [{ description: `Delivery partner tracking: ${url}` }],
    })).toEqual({ carrier: target, number: 'OTHER12345', basis: 'partner' });
  });
  it.each(['https://post.ch.evil.test', 'https://post.ch@evil.test', 'https://evil.test/post.ch', 'Swiss Post maybe'])('does not trust ambiguous partner text: %s', (description) => {
    expect(deliveryHandoff('aliexpress', 'OTHER12345', { last_status_text: description })).toBeNull();
  });
  it('ignores self-links and conflicting partner links', () => {
    expect(deliveryHandoff('posti', 'OTHER12345', { last_status_text: 'https://www.posti.fi/en/tracking' })).toBeNull();
    expect(deliveryHandoff('la-poste', 'OTHER12345', { last_status_text: 'https://www.posti.fi/ and https://www.post.ch/' })).toBeNull();
    expect(deliveryHandoff('spring-gds', 'LX999999987NL', {
      destination_country: 'CH', last_status_text: 'https://www.posti.fi/ and https://www.post.ch/',
    })).toBeNull();
  });
});

describe('the hand-over an answer without history names', () => {
  const named = (options: { deliveryCarrier?: string; deliveryTrackingNumber?: string }) =>
    new NoHistoryError('JRT', undefined, { reason: 'listed', ...options });

  it('proposes the partner and number the error names, however deeply it is wrapped', () => {
    const error = named({ deliveryCarrier: 'posti', deliveryTrackingNumber: 'LOCAL12345' });
    const expected = { carrier: 'posti', number: 'LOCAL12345', basis: 'partner' };
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', error)).toEqual(expected);
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', new Error('Lookup failed', { cause: new Error('Step failed', { cause: error }) }))).toEqual(expected);
    // A partner named without a number of its own is asked about the carrier's.
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', named({ deliveryCarrier: 'usps' }))).toEqual({ carrier: 'usps', number: 'JRT0000000002ZZ', basis: 'partner' });
  });

  it('proposes the one carrier whose high-confidence rule claims a number named without its carrier', () => {
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', named({ deliveryTrackingNumber: '1Z999AA10123456784' })))
      .toEqual({ carrier: 'ups', number: '1Z999AA10123456784', basis: 'reference' });
  });

  it('applies the checks a result\'s hand-over gets', () => {
    for (const options of [
      { deliveryCarrier: 'unregistered-carrier', deliveryTrackingNumber: 'LOCAL12345' },
      { deliveryCarrier: 'posti', deliveryTrackingNumber: 'bad?number' },
      // Blue Dart looks up only its own eleven-digit waybills.
      { deliveryCarrier: 'blue-dart', deliveryTrackingNumber: 'LOCAL12345' },
      { deliveryCarrier: 'jrt', deliveryTrackingNumber: 'LOCAL12345' },
    ]) expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', named(options))).toBeNull();
  });

  it('proposes nobody when no answer without history names a hand-over', () => {
    // A postal item's destination post is a guess about a result, not a hand-over an error names.
    expect(noHistoryHandoff('la-poste', 'CW123456785FR', named({}), 'FI')).toBeNull();
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', new IndeterminateError('JRT'))).toBeNull();
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', undefined)).toBeNull();
    expect(noHistoryHandoff('jrt', 'JRT0000000002ZZ', { deliveryCarrier: 'posti', deliveryTrackingNumber: 'LOCAL12345' })).toBeNull();
  });
});

describe('new guest adapter handoff eligibility', () => {
  it('offers Aeropost only for its supported Costa Rican shipper references', () => {
    expect(hasDirectHandoffAdapter('aeropost', 'CR0000000199')).toBe(true);
    for (const number of ['RR000000005CR', '1Z999AA10123456784', 'CR00000001990']) {
      expect(hasDirectHandoffAdapter('aeropost', number)).toBe(false);
    }
  });

  it('offers the native postal leg and explicitly named forwarder without replacing issuer detection', () => {
    expect(hasDirectHandoffAdapter('libanpost', 'RR000000005GB')).toBe(true);
    expect(hasDirectHandoffAdapter('western-bid', 'WBX000000000199')).toBe(true);
    expect(detectCarrierMatch('RR000000005GB').carrier).not.toBe('libanpost');
  });
});
