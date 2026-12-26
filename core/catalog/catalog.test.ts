import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { plainHttpFrontDoors } from '../../scripts/plain-http-front-doors.mjs';
import {
  AUTOMATIC_CARRIER_IDS,
  CARRIERS,
  CARRIER_NAMES,
  SELECTABLE_CARRIERS,
  TRACKING_LINK_RULES,
  activeRequirements,
  carrierAdapter,
  carrierDefinition,
  carrierInfo,
  carrierLinkRules,
  carrierRequirements,
  carrierTimezone,
  localizedCarrierUrl,
  pickupRequirement,
  requirementSatisfied,
  tracksAutomatically,
  trackingNumberForLink,
} from './index.js';
import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from './definitions.js';
import { carrierTakesPostcode, normalizeCarrierInputs } from './inputs.js';
import { parcelTrackingLinks } from './parcel.js';

/**
 * Per-carrier expectations stay in src/lib/carriers.test.ts. What this file
 * covers is the derivation itself: the fields `CARRIERS` computes from the
 * generated catalog and the lookups the server reads from it.
 */
describe('the derived CARRIERS record', () => {
  it('carries the catalog fields and a portal link built from the template', () => {
    expect(CARRIERS['swiss-post']).toMatchObject({
      id: 'swiss-post',
      name: 'Swiss Post',
      capabilities: { selectable: true, timezone: 'Europe/Zurich', tracking: { mode: 'automatic', adapter: 'swiss-post' } },
    });
    expect(CARRIERS['swiss-post'].trackingUrl?.('RA999999987CH'))
      .toBe('https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA999999987CH');
    expect(CARRIERS['swiss-post'].trackingSearchUrl).toBe('https://www.post.ch/de/empfangen/sendung-verfolgen');
    expect(CARRIERS['swiss-post'].helpUrl).toBe('https://www.post.ch/de/hilfe-und-kontakt/empfangen');
    expect(SELECTABLE_CARRIERS.every((carrier) => carrier.capabilities.selectable)).toBe(true);
    expect(tracksAutomatically('swiss-post')).toBe(true);
  });

  it('links every carrier over HTTPS, unless its site serves none', () => {
    for (const carrier of Object.values(CARRIERS)) {
      const scheme = Object.hasOwn(plainHttpFrontDoors, carrier.id) ? 'https?' : 'https';
      for (const url of [carrier.trackingUrl?.('AB 12/3'), carrier.trackingUrl?.('AB 12/3', '1234 AB'), carrier.trackingSearchUrl, carrier.helpUrl]) {
        if (url) expect(url, carrier.id).toMatch(new RegExp(`^${scheme}://[^/]+/`));
      }
    }
  });

  it('says which numbers a carrier tracks no further than its own country', () => {
    // PostNL's tracker names no carrier in the destination country for Spring's 18-digit numbers;
    // an S10 number goes on to the destination post under the same number.
    expect(CARRIERS['spring-gds'].hidesDestinationLeg?.('100000000000000001')).toBe(true);
    expect(CARRIERS['spring-gds'].hidesDestinationLeg?.('RR123456785NL')).toBe(false);
    expect(CARRIERS['swiss-post'].hidesDestinationLeg).toBeUndefined();
  });

  it('translates the placeholder carrier names and falls back to the unknown carrier', () => {
    expect(carrierInfo('unknown', 'fr').name).toBe('Transporteur inconnu');
    expect(carrierInfo('unknown', 'ru').name).toBe('Неизвестная служба доставки');
    expect(carrierInfo('unknown', 'uk').name).toBe('Невідома служба доставки');
    expect(carrierInfo('unknown', 'zh').name).toBe('未知快递公司');
    expect(carrierInfo('unknown').name).toBe(CARRIERS.unknown.name);
    expect(carrierInfo('not-a-carrier' as 'unknown').id).toBe('unknown');
  });

  it('shortens the numbers whose portal expects a different form', () => {
    expect(trackingNumberForLink('dex-pk', 'pkdex748316205')).toBe('PK-DEX748316205');
    expect(trackingNumberForLink('dex-pk', 'PK-DEX748316205')).toBe('PK-DEX748316205');
    expect(trackingNumberForLink('dex-pk', 'PKDEX7483162057')).toBe('PKDEX7483162057');
    expect(CARRIERS['dex-pk'].trackingUrl?.('pkdex748316205')).toBe('https://www.dex.com.pk/tracking?references=PK-DEX748316205');
    expect(CARRIERS.pargo.trackingUrl?.('PAR7846130952')).toBe('https://track.pargo.co.za/?code=PAR7846130952');
    expect(trackingNumberForLink('mondial-relay', '12123999999999999999999987')).toBe('121239999999');
    expect(trackingNumberForLink('mondial-relay', '12123999990102')).toBe('121239999901');
    // Border Express's tracker takes the consignment a unit's barcode is read into.
    expect(trackingNumberForLink('border-express', 'ZZZZBX00000010000001')).toBe('ZZZZ010000');
    expect(trackingNumberForLink('border-express', '00000001')).toBe('00000001');
    expect(trackingNumberForLink('jd-logistics', 'JDVA00000000000-1-1-')).toBe('JDVA00000000000');
    expect(trackingNumberForLink('jd-logistics', 'JDVA00000000000')).toBe('JDVA00000000000');
    expect(trackingNumberForLink('forza-delivery', 'FD99999981-1')).toBe('FD99999981');
    expect(trackingNumberForLink('forza-delivery', 'FD999999812')).toBe('FD999999812');
    expect(trackingNumberForLink('c-chez-vous', 'ABC12345678-75001')).toBe('ABC12345678--75001');
    expect(trackingNumberForLink('the-courier-guy', 'ld 000001')).toBe('LD-000001');
    expect(trackingNumberForLink('the-courier-guy', 'DD-000001')).toBe('DD-000001');
    expect(trackingNumberForLink('the-courier-guy', 'TESTA1')).toBe('TESTA1');
    expect(trackingNumberForLink('swiss-post', 'RA999999987CH')).toBe('RA999999987CH');
    expect(trackingNumberForLink('postlogistics', '19999980001')).toBe('19999980-001');
    expect(trackingNumberForLink('cdl', '1999999800')).toBe('199999980-0');
    expect(trackingNumberForLink('cdl', '199999980-0')).toBe('199999980-0');
    expect(trackingNumberForLink('cdl', 'CDL00000000001')).toBe('CDL00000000001');
    // Orian's page finds a house number only with the hyphen before its last digit.
    expect(trackingNumberForLink('orian', '5073182641')).toBe('507318264-1');
    expect(trackingNumberForLink('orian', '507318264-1')).toBe('507318264-1');
    // tnt.it finds a waybill without the check digit its label prints after a dash, tnt.com a consignment without GE and WW.
    expect(trackingNumberForLink('tnt-it', 'ZZ99999980-7')).toBe('ZZ99999980');
    expect(trackingNumberForLink('tnt-it', 'ZZ00000001')).toBe('ZZ00000001');
    // TForce Freight's page takes the PRO a PARS number carries.
    expect(trackingNumberForLink('tforce-freight', '2205123456782')).toBe('123456782');
    expect(trackingNumberForLink('tforce-freight', '123456782')).toBe('123456782');
    expect(trackingNumberForLink('tnt', 'GE123456785WW')).toBe('123456785');
    expect(trackingNumberForLink('tnt', '123456785')).toBe('123456785');
    // ASAP Couriers' page, which holds Pack-Man's vouchers, finds one only with the hyphen after its letter.
    expect(trackingNumberForLink('pack-man', 'A00000017')).toBe('A-00000017');
    expect(trackingNumberForLink('pack-man', 'a-00000017')).toBe('A-00000017');
    expect(trackingNumberForLink('pack-man', 'SAMPLE')).toBe('SAMPLE');
    expect(trackingNumberForLink('asap-couriers', 'A00000017')).toBe('A-00000017');
    expect(trackingNumberForLink('asap-couriers', 'AB00000017')).toBe('AB00000017');
    expect(trackingNumberForLink('gogo-xpress', 'zxqa00000001')).toBe('ZXQA-0000-0001');
    expect(trackingNumberForLink('gogo-xpress', 'ZXQA-0000-0001')).toBe('ZXQA-0000-0001');
    expect(trackingNumberForLink('gogo-xpress', '000000000001')).toBe('000000000001');
    expect(CARRIERS['gogo-xpress'].trackingUrl?.('zxqa00000001')).toBe('https://app.gogoxpress.com/track/ZXQA-0000-0001');
    expect(trackingNumberForLink('zr-express', '00000000ZR')).toBe('00-000000-ZR');
    expect(trackingNumberForLink('zr-express', '00-000000-zr')).toBe('00-000000-ZR');
    expect(trackingNumberForLink('zr-express', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS['zr-express'].trackingUrl?.('00000000ZR')).toBe('https://www.zrexpress.net/suivi?tn=00-000000-ZR');
    // MHI's tracker finds a P series number only with its label's dashes, and the other series without them.
    expect(trackingNumberForLink('mhi', 'mhi999p000000017')).toBe('MHI-999-P000000017');
    expect(trackingNumberForLink('mhi', 'MHI-999-P000000017')).toBe('MHI-999-P000000017');
    expect(trackingNumberForLink('mhi', 'MHI999W000000000017')).toBe('MHI999W000000000017');
    expect(trackingNumberForLink('mhi', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.mhi.trackingUrl?.('MHI999P000000017')).toBe('https://www.trackmail.co.uk/?Tracking=MHI-999-P000000017&command=Track');
    expect(trackingNumberForLink('noest', 'abc12300000000')).toBe('ABC-123-00000000');
    expect(trackingNumberForLink('noest', 'ABC-123-00000000')).toBe('ABC-123-00000000');
    expect(trackingNumberForLink('noest', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.noest.trackingUrl?.('ABC12300000000')).toBe('https://app.noest-dz.com/list/t/ABC-123-00000000');
    expect(trackingNumberForLink('paperfly', '010980000000A1A1')).toBe('010980-000000-A1-A1');
    expect(trackingNumberForLink('paperfly', 'z0109800000a1a1')).toBe('Z-010980-0000-A1-A1');
    expect(trackingNumberForLink('paperfly', 'PFLBDZZ0000000000')).toBe('PFL-BD-ZZ-0000000000');
    expect(trackingNumberForLink('paperfly', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.paperfly.trackingUrl?.('01098000000A1A1')).toBe('https://go.paperfly.com.bd/track/order/010980-00000-A1-A1');
    expect(CARRIERS['pack-man'].trackingUrl?.('A00000017')).toBe('https://asapcouriers.gr/tracking?number=A-00000017');
    expect(trackingNumberForLink('upaya', 'qqqqqq000000000000')).toBe('QQQQQQ00000-0000000');
    expect(trackingNumberForLink('upaya', 'QQQQQQ0000-0000000')).toBe('QQQQQQ0000-0000000');
    expect(trackingNumberForLink('upaya', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.upaya.trackingUrl?.('QQQQQQ000000000000')).toBe('https://upaya.com.np/track/?tracking=QQQQQQ00000-0000000');
    expect(trackingNumberForLink('flippost', '000000009')).toBe('00-0000009');
    expect(trackingNumberForLink('flippost', '0000009')).toBe('000-0009');
    expect(trackingNumberForLink('flippost', '00 0000009')).toBe('00-0000009');
    // Eight digits are four and four or two and three and three: they stay as given.
    expect(trackingNumberForLink('flippost', '00000009')).toBe('00000009');
    expect(trackingNumberForLink('flippost', '00-000-009')).toBe('00-000-009');
    expect(trackingNumberForLink('flippost', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.flippost.trackingUrl?.('000000009')).toBe('https://flippost.com/instruments/online/?number=00-0000009');
    expect(trackingNumberForLink('ecoscooting', 'prt 0000000 1234 000000001')).toBe('CNPRT00000001234000000001');
    expect(trackingNumberForLink('rhenus-it', '00000001701')).toBe('000000017-01');
    expect(trackingNumberForLink('rhenus-it', '000000017-01')).toBe('000000017-01');
    expect(trackingNumberForLink('rhenus-it', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS['rhenus-it'].trackingUrl?.('00000001701')).toBe('https://tracking.rhenusitalia.it/rhenus/tracking.jsf?s=000000017-01');
    expect(trackingNumberForLink('sway', 'swy000000017')).toBe('SWY-000000017');
    expect(trackingNumberForLink('sway', 'C000000000000000000A')).toBe('c000000000000000000a');
    expect(trackingNumberForLink('sway', 'SAMPLE')).toBe('SAMPLE');
    expect(CARRIERS.sway.trackingUrl?.('SWY000000017')).toBe('https://track.shipsway.com/SWY-000000017');
    expect(trackingNumberForLink('ecoscooting', 'CNPRT00000001234000000001')).toBe('CNPRT00000001234000000001');
    expect(trackingNumberForLink('ecoscooting', '000000000000000001')).toBe('000000000000000001');
    expect(CARRIERS.postlogistics.trackingUrl?.('19999980001'))
      .toBe('https://tt.swisspost-cargo.com/public/trackandtrace/19999980-001');
    expect(trackingNumberForLink('gofo-fr', 'PK00000000000000000001'))
      .toBe('PK-0000000000000000000-1');
    expect(CARRIERS['gofo-fr'].trackingUrl?.('PK00000000000000000001'))
      .toBe('https://www.gofo.com/fr/tracking-results/?id=PK-0000000000000000000-1');
  });

  it("opens J&T Thailand's own page for its waybills, and the Philippine page for the others", () => {
    const link = CARRIERS['j-and-t'].trackingUrl!;
    expect(link('jtth 0000 0000 0001')).toBe('https://www.jtexpress.co.th/service/track?waybillNo=JTTH000000000001');
    expect(link('JT0000000000001')).toBe('https://www.jtexpress.ph/track-and-trace?flag=1&waybillNo=JT0000000000001');
  });

  it('fills every placeholder of a template that names the number twice', () => {
    expect(CARRIERS['fedex-pl'].trackingUrl?.('6230000000005'))
      .toBe('https://fds2tracking.emea.fedex.com/#/preview?packages=6230000000005&trackingKey=6230000000005');
    for (const carrier of Object.values(CARRIERS)) {
      expect(carrier.trackingUrl?.('ZZ0000000000') ?? '', carrier.id).not.toContain('{trackingNumber}');
    }
  });

  it('routes Ninja Van portal links to the identifier\'s national network', () => {
    for (const country of ['sg', 'my', 'id', 'ph', 'th', 'vn']) {
      const number = `NL${country.toUpperCase()}A00000000`;
      const host = country === 'id' ? 'www.ninjaxpress.co' : 'www.ninjavan.co';
      expect(CARRIERS['ninja-van'].trackingUrl?.(number))
        .toBe(`https://${host}/en-${country}/tracking?id=${number}`);
    }
    expect(CARRIERS['ninja-van'].trackingUrl?.('njvtt 00000000000'))
      .toBe('https://www.ninjaxpress.co/en-id/tracking?id=NJVTT00000000000');
    expect(CARRIERS['ninja-van'].trackingUrl?.('UNSCOPED00000000'))
      .toBe('https://www.ninjavan.co/en-my/tracking?id=UNSCOPED00000000');
  });
});

describe('the catalog lookups the server reads', () => {
  it('answers timezone, adapter and automatic-carrier questions', () => {
    expect(carrierTimezone('swiss-post')).toBe('Europe/Zurich');
    expect(carrierAdapter('swiss-post')).toBe('swiss-post');
    expect(carrierAdapter('amazon-logistics')).toBeNull();
    expect(AUTOMATIC_CARRIER_IDS.has('swiss-post')).toBe(true);
    expect(AUTOMATIC_CARRIER_IDS.has('amazon-logistics')).toBe(false);
    expect(CARRIER_NAMES.get('swiss-post')).toBe('Swiss Post');
    expect(() => carrierDefinition('not-a-carrier')).toThrow(RangeError);
  });

  it('gives a carrier that delivers on one clock that zone, and none to one that delivers on several', () => {
    expect(carrierTimezone('brt')).toBe('Europe/Rome');
    expect(carrierTimezone('royal-mail')).toBe('Europe/London');
    expect(carrierTimezone('parcelforce')).toBe('Europe/London');
    expect(carrierTimezone('the-courier-guy')).toBe('Africa/Johannesburg');
    for (const carrier of ['ups', 'australia-post', 'ecoscooting', 'inpost', 'gofo']) expect(carrierTimezone(carrier), carrier).toBe('UTC');
  });

  it('anchors the server requirement filter and leaves the form filter unanchored', () => {
    // A 26-digit Mondial Relay label barcode carries its own check digits.
    expect(activeRequirements('mondial-relay', '12123999999999999999999987')).toEqual([]);
    expect(activeRequirements('mondial-relay', '12345678').map((item) => item.validator)).toEqual(['internationalPostcode']);
    expect(carrierRequirements('mondial-relay', '12345678').map((item) => item.field)).toEqual(['postcode']);
    // The brand forms are found without a postcode.
    expect(activeRequirements('mondial-relay', '1212399999')).toEqual([]);
    expect(activeRequirements('mondial-relay', '121239999999')).toEqual([]);
    expect(activeRequirements('swiss-post', 'RA999999987CH')).toEqual([]);
  });

  it('tells optional postcodes from required ones', () => {
    expect(activeRequirements('dpd', '06080000000001')).toMatchObject([{ field: 'postcode', optional: true }]);
    // The server's rule says when an optional postcode shows more of the parcel.
    const [rule] = activeRequirements('dpd-de', '06080000000001');
    expect(rule?.showsMore).toBe(true);
    // Paack's numbers for Evri International parcels track without one.
    expect(activeRequirements('paack', 'PAACK12345')).toMatchObject([{ field: 'postcode', optional: true }]);
    // GLS shows its overview to anyone: a Track ID's postcode adds the scans.
    expect(activeRequirements('gls-de', 'AB12CD34')).toMatchObject([{ field: 'postcode', optional: true, showsMore: true }]);
    for (const [carrier, number] of [
      ['gls-ch', '999999999916'],
      ['gls-de', '123456789018'],
      ['heppner', '99999980'],
      ['mondial-relay', '12345678'],
    ] as const) {
      expect(activeRequirements(carrier, number).map((item) => item.optional), carrier).toEqual([undefined]);
    }
  });

  it('keeps the postcode that names where a parcel waits out of the requirements, and takes it when it is given', () => {
    const number = '00340434640000000004';
    for (const any of [number, '999999999990', 'CD999999995DE']) {
      expect(activeRequirements('dhl', any), any).toEqual([]);
      expect(carrierTakesPostcode('dhl', any), any).toBe(true);
    }
    expect(carrierRequirements('dhl', number)).toEqual([]);
    expect(pickupRequirement('dhl', number)).toMatchObject({ field: 'postcode', optional: true });
    expect(pickupRequirement('dhl-express', '9999999995')).toBeUndefined();
    expect(normalizeCarrierInputs('dhl', number, '', ' 99999 ')).toMatchObject({ postcode: '99999' });
    expect(normalizeCarrierInputs('dhl', number, '', '')).toMatchObject({ postcode: null });
    expect(() => normalizeCarrierInputs('dhl', number, '', '?')).toThrow(TypeError);
  });

  it('asks each field once for a number, where a field has requirements for different numbers', () => {
    const split = Object.keys(CARRIERS).filter((carrier) => {
      const fields = (carrierDefinition(carrier as CarrierId).tracking.requirements ?? []).map(({ field }) => field);
      return new Set(fields).size < fields.length;
    }) as CarrierId[];
    expect(split.sort()).toEqual(['gls-de', 'planzer']);
    for (const carrier of split) {
      const { records } = JSON.parse(readFileSync(new URL(`../../carriers/${carrier}/numbers.json`, import.meta.url), 'utf8')) as {
        records: Array<{ number: string }>;
      };
      for (const number of ['', ...records.map((record) => record.number)]) {
        for (const asked of [carrierRequirements(carrier, number), activeRequirements(carrier, number)]) {
          const fields = asked.map(({ field }) => field);
          expect(new Set(fields).size, `${carrier} ${number}`).toBe(fields.length);
        }
      }
    }
  });
});

describe('requirementSatisfied', () => {
  const postcode = { pattern: '^[0-9]{4}$' };

  it('accepts a blank value only when the input is optional', () => {
    expect(requirementSatisfied({ ...postcode, optional: true }, '')).toBe(true);
    expect(requirementSatisfied({ ...postcode, optional: true }, '  ')).toBe(true);
    expect(requirementSatisfied(postcode, '')).toBe(false);
  });

  it('checks a typed value against the pattern either way', () => {
    expect(requirementSatisfied({ ...postcode, optional: true }, '800')).toBe(false);
    expect(requirementSatisfied({ ...postcode, optional: true }, ' 8000 ')).toBe(true);
    expect(requirementSatisfied(postcode, '8000')).toBe(true);
    expect(requirementSatisfied({}, 'anything')).toBe(true);
  });

  it('keeps each requirement to its own pattern across calls', () => {
    const letters = { pattern: '^[A-Z]{2}$' };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(requirementSatisfied(postcode, '8000')).toBe(true);
      expect(requirementSatisfied(letters, '8000')).toBe(false);
      expect(requirementSatisfied(letters, 'AB')).toBe(true);
    }
  });
});

describe('tracking links', () => {
  it('compiles every carrier link rule once', () => {
    expect(TRACKING_LINK_RULES.length).toBeGreaterThan(0);
    expect(carrierLinkRules('swiss-post')[0]!.domains).toContain('service.post.ch');
    expect(carrierLinkRules('swiss-post')[0]!.path).toBeInstanceOf(RegExp);
  });

  it('reads a number with every path, query and fragment pattern', () => {
    // Without a capture group the pattern reads nothing and filters nothing: a
    // rule limited to some pages lists them in pathPattern.
    for (const rule of TRACKING_LINK_RULES) {
      for (const pattern of [rule.path, rule.query, rule.fragment]) {
        if (pattern) expect(new RegExp(`${pattern.source}|`).exec('')!.length, `${rule.carrier} ${pattern.source}`).toBeGreaterThan(1);
      }
    }
  });

  it('localizes only the portals that support it', () => {
    expect(localizedCarrierUrl('swiss-post', 'https://service.post.ch/x', 'fr')).toContain('lang=fr');
    expect(localizedCarrierUrl('swiss-post', CARRIERS['swiss-post'].trackingUrl!('RA999999987CH'), 'fr'))
      .toBe('https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA999999987CH&lang=fr');
    // post.ch moves its search page to the language the parameter names.
    expect(localizedCarrierUrl('swiss-post', CARRIERS['swiss-post'].trackingSearchUrl!, 'fr'))
      .toBe('https://www.post.ch/de/empfangen/sendung-verfolgen?lang=fr');
    expect(localizedCarrierUrl('swiss-post', CARRIERS['swiss-post'].helpUrl!, 'it'))
      .toBe('https://www.post.ch/de/hilfe-und-kontakt/empfangen?lang=it');
    expect(localizedCarrierUrl('swiss-post', 'https://service.post.ch/x')).toBe('https://service.post.ch/x');
    expect(localizedCarrierUrl('dhl', 'https://www.dhl.com/x', 'fr')).toBe('https://www.dhl.com/x');
  });

  it('opens a carrier\'s page in the reader\'s language, and in English where the site lacks it', () => {
    const page = (id: CarrierId, locale?: string) => localizedCarrierUrl(id, CARRIERS[id].trackingUrl!('ZZ000000000ZZ'), locale);
    expect(page('gls-de')).toBe('https://gls-group.eu/EU/en/parcel-tracking?match=ZZ000000000ZZ');
    expect(page('gls-de', 'de')).toBe('https://gls-group.eu/DE/de/paketverfolgung?match=ZZ000000000ZZ');
    expect(page('gls-de', 'fr')).toBe(page('gls-de'));
    expect(page('la-poste', 'fr')).toBe('https://www.laposte.fr/outils/suivre-vos-envois?code=ZZ000000000ZZ');
    expect(page('la-poste', 'pl')).toBe('https://www.laposte.fr/outils/track-a-parcel?code=ZZ000000000ZZ');
    // Two parts of one address: the page's language and its country.
    expect(page('vinted-go', 'es')).toBe('https://vintedgo.com/es/tracking/ZZ000000000ZZ?country=es&region=europe');
    // The search page and a link the carrier sent follow the reader too.
    expect(localizedCarrierUrl('gls-fr', 'https://moncolis.gls-france.com/fr/00ZZ00Z0', 'en')).toBe('https://moncolis.gls-france.com/en/00ZZ00Z0');
    expect(localizedCarrierUrl('elta', CARRIERS.elta.trackingSearchUrl!, 'en')).toBe('https://www.elta.gr/en/track');
    expect(localizedCarrierUrl('elta', CARRIERS.elta.trackingSearchUrl!, 'nl')).toBe('https://www.elta.gr/track');
  });

  it('links GLS Spain\'s parcel page with the postcode, and its form without', () => {
    const link = (postcode?: string) => CARRIERS['gls-es'].trackingUrl!('1000000001', postcode);
    expect(link('28001')).toBe('https://mygls.gls-spain.es/e/1000000001/28001/es');
    expect(link()).toBe('https://gls-group.com/ES/es/recibir-paquetes/seguimiento-envio/');
  });

  it('links a parcel to the source of its displayed result', () => {
    expect(parcelTrackingLinks({ carrier: 'swiss-post', trackingNumber: 'RA999999987CH' })).toEqual([{
      carrier: CARRIERS['swiss-post'],
      name: 'Swiss Post',
      url: 'https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA999999987CH',
      active: true,
      ready: true,
      role: 'active',
    }]);
  });

  it('fills in the parcel\'s delivery postcode where the carrier\'s page reads it', () => {
    // Synthetic number and postcodes.
    const parcel = { carrier: 'mondial-relay' as const, trackingNumber: '12345678' };
    const link = (fields: Partial<Parameters<typeof parcelTrackingLinks>[0]>) => parcelTrackingLinks({ ...parcel, ...fields })[0]?.url;
    const plain = 'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678';
    expect(link({ dpdPostcode: ' 75001 ' })).toBe(`${plain}&codePostal=75001`);
    expect(link({ dpdPostcode: '1234 AB' })).toBe(`${plain}&codePostal=1234%20AB`);
    expect(link({})).toBe(plain);
    expect(link({ dpdPostcode: '  ' })).toBe(plain);
    // Not a postcode the carrier refused.
    expect(link({ dpdPostcode: '75001', postcodeRefused: true })).toBe(plain);
    expect(link({ dpdPostcode: '75001', dpdPostcodeVerified: false })).toBe(plain);
    // Not on another carrier's page or under another number.
    expect(link({ dpdPostcode: '75001', trackingSource: 'la-poste' })).not.toContain('75001');
    expect(link({ dpdPostcode: '75001', activeTrackingNumber: '87654321' })).toBe(plain.replace('12345678', '87654321'));
    // A page that reads no postcode gets none.
    expect(parcelTrackingLinks({ carrier: 'swiss-post', trackingNumber: 'RA999999987CH', dpdPostcode: '8000' })[0]?.url)
      .toBe('https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA999999987CH');
  });

  it('ends Colis Privé\'s 12-character number with the postcode, as its page takes it', () => {
    // Synthetic numbers.
    const link = (trackingNumber: string, dpdPostcode?: string) =>
      new URL(parcelTrackingLinks({ carrier: 'colis-prive', trackingNumber, dpdPostcode })[0]!.url).searchParams.get('numColis');
    expect(link('AB0000000001', '75001')).toBe('AB000000000175001');
    expect(link('AB0000000001', 'BE 1000')).toBe('AB0000000001B1000');
    expect(link('AB0000000001', 'l-1234')).toBe('AB0000000001L1234');
    expect(link('AB0000000001')).toBe('AB0000000001');
    // A postcode its page knows no form of stays out, and a number that ends in its own takes no second one.
    expect(link('AB0000000001', 'SW1A 1AA')).toBe('AB0000000001');
    expect(link('AB000000000175001', '75001')).toBe('AB000000000175001');
  });

  it('opens the BRT page that knows the kind of number', () => {
    const link = (trackingNumber: string) => parcelTrackingLinks({ carrier: 'brt', trackingNumber })[0]!.url;
    const page = 'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm';
    const shipment = `${page}&Nspediz=000000000001&RicercaNumeroSpedizione=Ricerca&lang=en`;
    expect(link('000000000001')).toBe(shipment);
    expect(link('BRT 000000000001')).toBe(shipment);
    expect(link('000000000000001')).toBe(`${page}&ChiSono=000000000000001&RicercaChiSono=Ricerca&lang=en`);
    expect(link('EOB00000000000000001')).toBe(`${page}&ChiSono=EOB00000000000000001&RicercaChiSono=Ricerca&lang=en`);
    expect(link('99000000000002')).toBe(CARRIERS.brt.trackingUrl!('99000000000002'));
    expect(link('99000000000002')).toContain('brtCode=99000000000002');
  });

  it('opens the Correo Argentino form that knows the kind of number', () => {
    const link = (trackingNumber: string) => parcelTrackingLinks({ carrier: 'correo-argentino', trackingNumber })[0]!.url;
    const forms = 'https://www.correoargentino.com.ar/formularios';
    expect(link('00099999999A99999999999')).toBe(`${forms}/e-commerce?id=00099999999A99999999999`);
    expect(link('RR 000 000 005 CN')).toBe(`${forms}/oidn?id=RR000000005CN`);
    expect(link('CP000000005AR')).toBe(`${forms}/ondnc`);
  });

  it('opens a EURODIS barcode, and the form for a shipment number', () => {
    const link = (trackingNumber: string) => parcelTrackingLinks({ carrier: 'eurodis', trackingNumber })[0]!.url;
    expect(link('158000000000000000000001')).toBe('https://eurodis.com/track-trace?158000000000000000000001');
    expect(link('0000000000001')).toBe('https://eurodis.com/track-trace');
  });

  it('signs Yanwen\'s parcel page as its own form does', () => {
    expect(parcelTrackingLinks({ carrier: 'yanwen', trackingNumber: 'uk 000 000 005 yp' })[0]!.url)
      .toBe('https://track.yw56.com.cn/en/querydel?nums=UK000000005YP&cyp=7cbe10bb0451c723ffac72e72cb79aa2');
  });

  it('gives a postcode page only beside the carrier\'s own, on its host or one its links name', () => {
    for (const [id, definition] of Object.entries(CARRIER_DEFINITIONS)) {
      const template = definition.postcodeTrackingUrlTemplate;
      if (!template) continue;
      expect(definition.trackingUrlTemplate, id).toBeDefined();
      expect([new URL(definition.trackingUrlTemplate!).host, ...(definition.linkRules ?? []).flatMap(rule => rule.domains)], id)
        .toContain(new URL(template).host);
      expect(template, id).toMatch(/\{trackingNumber\}.*\{postcode\}|\{postcode\}.*\{trackingNumber\}/);
    }
  });
});

describe('saved tracking links', () => {
  // Synthetic numbers and access key.
  const UPS = '1Z9999999999999999';
  const UPS_LINK = `https://www.ups.com/track?tracknum=${UPS}`;
  const PLANZER = '9999012345678';
  const PLANZER_SHARED = `https://trackandtrace.planzergroup.com/shared/sendungen/${PLANZER}?accessKey=${'synthetic_access_key_'.padEnd(40, '0')}`;
  const linkOf = (trackingUrl: string, carrier: 'ups' | 'planzer' = 'ups', trackingNumber = UPS) =>
    parcelTrackingLinks({ carrier, trackingNumber, trackingUrl })[0]?.url;

  it('keeps a saved link on the carrier\'s own host', () => {
    expect(linkOf(`https://www.ups.com/track?loc=fr_FR&tracknum=${UPS}`)).toBe(`https://www.ups.com/track?loc=fr_FR&tracknum=${UPS}`);
    // A host the carrier's link rules name is the carrier's too.
    expect(linkOf(`https://wwwapps.ups.com/WebTracking/track?trackNums=${UPS}`)).toBe(`https://wwwapps.ups.com/WebTracking/track?trackNums=${UPS}`);
  });

  it('replaces a saved link that is not the carrier\'s with its catalog link', () => {
    for (const saved of [
      'javascript:alert(document.domain)',
      `https://tracking.example.com/${UPS}`,
      `https://ups.com.example.net/track?tracknum=${UPS}`,
      `http://www.ups.com/track?tracknum=${UPS}`,
      `https://www.ups.com@tracking.example.com/${UPS}`,
      'not a link',
    ]) expect(linkOf(saved), saved).toBe(UPS_LINK);
  });

  it('keeps a capability link only when it passes the carrier\'s check', () => {
    expect(linkOf(PLANZER_SHARED, 'planzer', PLANZER)).toBe(PLANZER_SHARED);
    const catalog = `https://tracking.app.planzer.ch/delivery/info?deliveryNumber=${PLANZER}`;
    // On the shared page's host, without its access key or for another shipment.
    expect(linkOf(`https://trackandtrace.planzergroup.com/shared/sendungen/${PLANZER}`, 'planzer', PLANZER)).toBe(catalog);
    expect(linkOf(PLANZER_SHARED.replace(PLANZER, '9999012345679'), 'planzer', PLANZER)).toBe(catalog);
  });

  it('checks the saved link of the earlier journey the same way', () => {
    const parcel = { carrier: 'swiss-post' as const, trackingNumber: '99.00.000000.00000000', originalCarrier: 'ups' as const,
      originalTrackingNumber: UPS };
    const history = (originalTrackingUrl: string) => parcelTrackingLinks({ ...parcel, originalTrackingUrl })
      .filter((link) => link.role === 'history').map((link) => link.url);
    expect(history('javascript:alert(document.domain)')).toEqual([UPS_LINK]);
    expect(history(`https://tracking.example.com/${UPS}`)).toEqual([UPS_LINK]);
    expect(history(`https://www.ups.com/track?loc=de_DE&tracknum=${UPS}`)).toEqual([`https://www.ups.com/track?loc=de_DE&tracknum=${UPS}`]);
  });
});

it('checks the tenant and parcel on shared freight links', () => {
  const number = 'TESTFREIGHT1';
  const own = carrierInfo('fmd-distribution').trackingUrl!(number);
  const alternate = own.replace('boldetail.htm?wbtn=PRO&wpro1=', 'facts.htm?pronum=');
  expect(parcelTrackingLinks({ carrier: 'fmd-distribution', trackingNumber: number, trackingUrl: alternate })[0]?.url).toBe(alternate);
  for (const saved of [carrierInfo('ross-express').trackingUrl!(number), own.replace(number, 'OTHER')]) {
    expect(parcelTrackingLinks({ carrier: 'fmd-distribution', trackingNumber: number, trackingUrl: saved })[0]?.url).toBe(own);
  }
});
