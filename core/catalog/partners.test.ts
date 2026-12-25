import { describe, expect, it } from 'vitest';
import type { CarrierResult } from '../result/index.js';
import { finishAdapterAnswer } from '../adapter/run.js';
import { carrierOfPartnerNumber, namedPartner, withPartnerName } from './partners.js';

const answer = (more: Partial<CarrierResult>): CarrierResult => ({ status: 'in_transit', events: [], ...more });

describe('the carrier a partner\u2019s number names', () => {
  it('names the one carrier whose rule claims the number, where it works', () => {
    expect(carrierOfPartnerNumber('GFUS01000000000001', 'US')).toBe('gofo');
    expect(carrierOfPartnerNumber('GFUS01000000000001', 'FR')).toBeUndefined();
    // A bare run of digits is several carriers'.
    expect(carrierOfPartnerNumber('1234567890123', 'DE')).toBeUndefined();
  });

  it('names the only carrier there that number evidence backs, or that offers a number with letters', () => {
    // iMile's waybills open with a month, a day and a year.
    for (const country of ['DE', 'IT', 'AU']) expect(carrierOfPartnerNumber('6010226000001', country)).toBe('imile');
    expect(carrierOfPartnerNumber('6010226000001', 'FR')).toBeUndefined();
    expect(carrierOfPartnerNumber('EM0000000000000001CA', 'CA')).toBe('emile');
    expect(carrierOfPartnerNumber('EM0000000000000001CA', 'US')).toBeUndefined();
    // Digits alone that one carrier there offers can be anybody's, and so can an integrator's shape.
    expect(carrierOfPartnerNumber('00000000000001', 'EE')).toBeUndefined();
    expect(carrierOfPartnerNumber('123456789012', 'US')).toBeUndefined();
    expect(withPartnerName('js-express', answer({ delivery_tracking_number: '6010226000001', destination_country: 'DE' })).delivery_carrier).toBe('imile');
  });

  it('names the partner of a series its forwarder numbers', () => {
    expect(carrierOfPartnerNumber('YW060000001', 'CA')).toBe('intelcom');
    expect(carrierOfPartnerNumber('YW060000001', 'US')).toBeUndefined();
  });

  it('names an integrator, which the catalog lists no countries for, wherever the parcel goes', () => {
    for (const country of ['US', 'FR', 'NZ']) expect(carrierOfPartnerNumber('1Z999AA10123456784', country)).toBe('ups');
    expect(namedPartner('example', 'UPS', 'https://www.ups.com', '1Z999AA10123456784', 'US')).toBe('ups');
    expect(namedPartner('example', 'FedEx', 'https://www.fedex.com', '123456789012', 'US')).toBe('fedex');
    expect(namedPartner('example', 'FedEx', 'https://www.fedex.com', 'GFUS01000000000001', 'US')).toBeUndefined();
    // A postal number's rule names a platform, which delivers nowhere.
    expect(carrierOfPartnerNumber('LX000000001ZZ', 'ZZ')).toBeUndefined();
  });

  it('names a post by a postal number only at home', () => {
    expect(carrierOfPartnerNumber('ZZ000000005GB', 'GB')).toBe('royal-mail');
    expect(carrierOfPartnerNumber('ZZ000000005GB', 'FR')).toBeUndefined();
  });

  it('names the post of an overseas territory, whose numbers are its country\u2019s', () => {
    for (const country of ['FR', 'RE', 'GP', 'MC']) {
      expect(carrierOfPartnerNumber('6A61031888418', country)).toBe('la-poste');
      expect(namedPartner('example', 'La Poste', '', 'RA999999987FR', country)).toBe('la-poste');
      expect(namedPartner('example', 'La Poste', '', 'ZZ000000005GB', country)).toBeUndefined();
    }
    for (const country of ['US', 'PR', 'GU']) expect(namedPartner('example', 'USPS', '', '9400111201080805483016', country)).toBe('usps');
    // New Caledonia has a post of its own.
    expect(carrierOfPartnerNumber('6A61031888418', 'NC')).toBeUndefined();
  });
});

describe('the partner a reply names', () => {
  it('takes the name or the site where that carrier works and its rules fit the number', () => {
    expect(namedPartner('example', 'Swiss Post', 'https://service.post.ch/ekp-web/ui/list', '990000000000000018', 'CH')).toBe('swiss-post');
    expect(namedPartner('example', 'Swiss Post', '', 'GFUS01000000000001', 'CH')).toBeUndefined();
    expect(namedPartner('example', 'Swiss Post', '', '990000000000000018', '')).toBeUndefined();
  });

  it('leaves a brand of several networks to the number', () => {
    expect(namedPartner('example', 'GOFO', 'https://www.gofo.com/us/', 'GFUS01000000000001', 'US')).toBe('gofo');
    expect(namedPartner('example', '', '', 'GFUS01000000000001', 'US')).toBeUndefined();
    expect(namedPartner('gofo', 'GOFO', 'https://www.gofo.com/us/', 'GFUS01000000000001', 'US')).toBeUndefined();
  });
});

describe('an answer that gives its partner\u2019s number and names nobody', () => {
  const unnamed = answer({ delivery_tracking_number: 'GFUS01000000000001', destination_country: 'US' });

  it('names the partner by the number, for every adapter', () => {
    expect(withPartnerName('techlink', unnamed)).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01000000000001' });
    expect(withPartnerName('techlink', { ...unnamed, destination_country: undefined, destination_country_name: 'United States' }).delivery_carrier).toBe('gofo');
    expect(finishAdapterAnswer('techlink', unnamed).delivery_carrier).toBe('gofo');
  });

  it('names nobody without the destination, for the carrier\u2019s own number, or against a carrier the reply names or links', () => {
    expect(withPartnerName('techlink', { ...unnamed, destination_country: undefined })).not.toHaveProperty('delivery_carrier');
    expect(withPartnerName('gofo', unnamed)).toBe(unnamed);
    expect(withPartnerName('techlink', { ...unnamed, delivery_carrier: 'usps' }).delivery_carrier).toBe('usps');
    const linked = { ...unnamed, events: [{ description: 'Handed over, see https://www.dhl.de/', time: '2026-01-02T09:00:00Z' }] };
    expect(withPartnerName('techlink', linked)).toBe(linked);
  });
});
