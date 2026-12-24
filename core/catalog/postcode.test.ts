import { describe, expect, it } from 'vitest';
import { parseTrackingInput } from '../detection/index.js';
import { carrierRequirements, requirementSatisfied } from './index.js';
import { carrierCapabilityUrl, normalizeCarrierInputs, normalizeDeliveryPostcode } from './inputs.js';
import { parcelTrackingLinks } from './parcel.js';

describe('universal recipient postcode', () => {
  it.each(['8000', '75001', 'SW1A 1AA', 'M5V 3L9', '1000-001'])('retains country-specific separators: %s', (postcode) => {
    expect(normalizeDeliveryPostcode(postcode.toLowerCase())).toBe(postcode);
  });
  it.each(['', 'ABC', '<script>123', '12', '1'.repeat(13), '123/456'])('rejects an invalid value', (postcode) => {
    expect(() => normalizeDeliveryPostcode(postcode)).toThrow(TypeError);
  });
});

describe('DPD postcode', () => {
  it('stays optional', () => {
    expect(normalizeCarrierInputs('dpd', '06080000000001', '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
  });
  it.each([
    ['8000', '8000'], [' 75001 ', '75001'], ['sw1a  1aa', 'SW1A 1AA'], ['1012 ab', '1012 AB'], ['00-001', '00-001'],
  ])('takes the postcode of any country DPD delivers in: %s', (typed, stored) => {
    expect(normalizeCarrierInputs('dpd', '06080000000001', '', typed)).toEqual({ trackingUrl: null, postcode: stored, phoneDigits: null, houseNumber: null });
  });
  it.each(['12', 'ABCDE', '1'.repeat(13), '75001/2', '75 - 001'])('rejects what no country writes: %s', (postcode) => {
    expect(() => normalizeCarrierInputs('dpd', '06080000000001', '', postcode)).toThrow('DPD Switzerland requires a valid delivery postcode');
  });
  it('asks the form for the same shape', () => {
    const [requirement] = carrierRequirements('dpd', '06080000000001');
    for (const value of ['8000', '75001', 'SW1A 1AA', 'sw1a 1aa', '1000-001']) expect(requirementSatisfied(requirement!, value)).toBe(true);
    for (const value of ['12', 'ABCDE', '1'.repeat(13), '75001/2']) expect(requirementSatisfied(requirement!, value)).toBe(false);
    // Browsers compile the field's pattern with the `v` flag.
    expect(() => new RegExp(requirement!.pattern!, 'v')).not.toThrow();
  });
});

describe('DPD Germany postcode', () => {
  it('keeps the postcode optional and retains leading zeroes when supplied', () => {
    expect(normalizeCarrierInputs('dpd-de', '01000000000001', '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('dpd-de', '01000000000001', '', ' 01001 ')).toEqual({ trackingUrl: null, postcode: '01001', phoneDigits: null, houseNumber: null });
  });
  it.each(['8000', '123456', 'ABCDE'])('rejects an invalid German postcode: %s', postcode => {
    expect(() => normalizeCarrierInputs('dpd-de', '01000000000001', '', postcode)).toThrow('five-digit delivery postcode');
  });
});

describe.each([
  ['mondial-relay', 'Mondial Relay', '12345678'],
  ['gls-de', 'GLS', '123456789018'],
] as const)('%s postcode', (carrier, name, number) => {
  it('stays required', () => {
    expect(() => normalizeCarrierInputs(carrier, number, '', '')).toThrow(`${name} requires the delivery postcode`);
  });
  it.each([
    ['75001', '75001'], ['1000', '1000'], [' 1012 ab ', '1012 AB'], ['1000-001', '1000-001'], ['L-1234', 'L-1234'],
  ])('takes the postcode of any country it delivers in: %s', (typed, stored) => {
    expect(normalizeCarrierInputs(carrier, number, '', typed)).toEqual({ trackingUrl: null, postcode: stored, phoneDigits: null, houseNumber: null });
  });
  it.each(['12', 'ABCDE', '1'.repeat(13), '75001/2'])('rejects what no country writes: %s', (postcode) => {
    expect(() => normalizeCarrierInputs(carrier, number, '', postcode)).toThrow(`${name} requires a valid delivery postcode`);
  });
  it('asks the form for the same shape, with no example of its own', () => {
    const [requirement] = carrierRequirements(carrier, number);
    expect(requirement).toMatchObject({ validator: 'internationalPostcode', maxLength: 12, inputMode: 'text' });
    expect(requirement!.placeholder).toBeUndefined();
    for (const value of ['1000', '75001', '1012 AB', '1000-001']) expect(requirementSatisfied(requirement!, value)).toBe(true);
    for (const value of ['12', 'ABCDE', '75001/2']) expect(requirementSatisfied(requirement!, value)).toBe(false);
  });
});

it('GLS Germany takes a Track ID without the postcode, which adds the scans, and requires it for a parcel number', () => {
  for (const number of ['AB12CD34', 'ABCDEF']) {
    expect(carrierRequirements('gls-de', number)).toMatchObject([{ field: 'postcode', optional: true, showsMore: true }]);
    expect(normalizeCarrierInputs('gls-de', number, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('gls-de', number, '', ' 1012 ab ').postcode).toBe('1012 AB');
  }
  // Eight digits, or a letter short of six, are no Track ID.
  for (const number of ['12345678', '12345678901', '123456789018', 'ABCDE1']) {
    expect(carrierRequirements('gls-de', number).map(({ optional }) => optional), number).toEqual([undefined]);
  }
});

describe('Mondial Relay numbers that need no postcode', () => {
  it.each(['1212345678', '121234567801', '12123456780102'])('asks no postcode for the brand form %s, and keeps one an older client sends', (number) => {
    expect(carrierRequirements('mondial-relay', number)).toEqual([]);
    expect(normalizeCarrierInputs('mondial-relay', number, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('mondial-relay', number, '', '1012 ab')).toEqual({ trackingUrl: null, postcode: '1012 AB', phoneDigits: null, houseNumber: null });
    expect(() => normalizeCarrierInputs('mondial-relay', number, '', '12')).toThrow('requires a valid delivery postcode');
  });
});

describe("a Mondial Relay link with the shop's brand", () => {
  // Synthetic shipment and brand.
  const kept = 'https://www.mondialrelay.fr/suivi-de-colis/?codeMarque=ZZ&numeroExpedition=12345678';
  const empty = { trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null };

  it.each([
    'https://www.mondialrelay.com/en-gb/parcel-tracking/?country=FR&ens=ZZEXAMPL&exp=12345678&language=EN',
    'https://www.mondialrelay.fr/suivi-de-colis?codeMarque=ZZ&numeroExpedition=12345678&codePostal=75001',
    'http://www.mondialrelay.fr/suivi-de-colis/?nexp=12345678&cmrq=ZZEXAMPL',
    'https://www.mondialrelay.be/fr-be/suivi-de-colis/?m=ZZ&numeroExpedition=12345678',
    kept,
  ])('stands for the postcode: %s', (link) => {
    expect(parseTrackingInput(link)).toMatchObject({ trackingNumber: '12345678', carrier: 'mondial-relay', trackingUrl: link });
    expect(carrierRequirements('mondial-relay', '12345678', link)).toEqual([]);
    expect(normalizeCarrierInputs('mondial-relay', '12345678', link, '')).toEqual({ ...empty, trackingUrl: kept });
    expect(normalizeCarrierInputs('mondial-relay', '12345678', link, '1012 ab')).toEqual({ ...empty, trackingUrl: kept, postcode: '1012 AB' });
    expect(carrierCapabilityUrl('mondial-relay', '12345678', link)).toBe(kept);
  });

  it('is left out, and the postcode asked for, when it names no brand or another shipment', () => {
    for (const link of [
      'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678',
      'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678&codeMarque=',
      'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678&codeMarque=Z',
      'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=87654321&codeMarque=ZZ',
    ]) {
      expect(carrierRequirements('mondial-relay', '12345678', link).map(({ field }) => field), link).toEqual(['postcode']);
      expect(() => normalizeCarrierInputs('mondial-relay', '12345678', link, ''), link).toThrow('requires the delivery postcode');
      expect(normalizeCarrierInputs('mondial-relay', '12345678', link, '75001'), link).toEqual({ ...empty, postcode: '75001' });
    }
    expect(parseTrackingInput('https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=12345678').trackingUrl).toBeUndefined();
  });

  it('is not needed beside a number that carries its brand, and is no other site’s', () => {
    expect(normalizeCarrierInputs('mondial-relay', '1212345678', 'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition=1212345678&codeMarque=ZZ', '')).toEqual(empty);
    for (const link of ['https://mondialrelay.fr.example.invalid/?numeroExpedition=12345678&codeMarque=ZZ', 'https://example.invalid/', 'no link']) {
      expect(() => normalizeCarrierInputs('mondial-relay', '12345678', link, '75001'), link).toThrow('A tracking URL is not used');
      expect(carrierRequirements('mondial-relay', '12345678', link), link).toHaveLength(1);
    }
    // Another carrier's requirements don't read a link.
    expect(carrierRequirements('colis-prive', '991122334455', kept)).toHaveLength(1);
  });

  it('opens the parcel for its owner', () => {
    expect(parcelTrackingLinks({ carrier: 'mondial-relay', trackingNumber: '12345678', trackingUrl: kept })[0]?.url).toBe(kept);
  });
});

describe('Colis Privé postcode', () => {
  it('asks for it only beside a bare 12-character number', () => {
    expect(carrierRequirements('colis-prive', '991122334455')).toMatchObject([{ field: 'postcode', validator: 'colisPrivePostcode' }]);
    expect(() => normalizeCarrierInputs('colis-prive', '991122334455', '', '')).toThrow('Colis Privé requires the delivery postcode');
    for (const number of ['99112233445575012', '991122334455B1000', '9911223344551000']) {
      expect(carrierRequirements('colis-prive', number)).toEqual([]);
      expect(normalizeCarrierInputs('colis-prive', number, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
      expect(() => normalizeCarrierInputs('colis-prive', number, '', '75012')).toThrow('not used');
    }
  });
  it.each([
    ['75012', '75012'], [' 75 012 ', '75012'], ['1000', '1000'], ['b1000', 'B1000'], ['B-1000', 'B1000'], ['be 1000', 'B1000'],
    ['L-1234', 'L1234'], ['lu1234', 'L1234'],
  ])('takes a French, Belgian or Luxembourg postcode: %s', (typed, stored) => {
    expect(normalizeCarrierInputs('colis-prive', '991122334455', '', typed)).toEqual({ trackingUrl: null, postcode: stored, phoneDigits: null, houseNumber: null });
  });
  it.each(['96000', '0999', '123', '750012', 'D1000', 'BL1000', 'SW1A 1AA'])('rejects what those countries do not write: %s', (postcode) => {
    expect(() => normalizeCarrierInputs('colis-prive', '991122334455', '', postcode))
      .toThrow('Colis Privé requires a French, Belgian or Luxembourg delivery postcode');
  });
  it('asks the form for the same shape', () => {
    const [requirement] = carrierRequirements('colis-prive', '991122334455');
    for (const value of ['75012', '1000', 'B1000', 'b-1000', 'BE 1000', 'L-1234', 'LU1234']) expect(requirementSatisfied(requirement!, value)).toBe(true);
    for (const value of ['123', '750012', '00000', '96000', '99999', '0999', 'D1000', 'BL1000', 'SW1A 1AA']) {
      expect(requirementSatisfied(requirement!, value)).toBe(false);
    }
    expect(() => new RegExp(requirement!.pattern!, 'v')).not.toThrow();
  });
});
