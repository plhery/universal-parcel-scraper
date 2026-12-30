import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../detection/detect.js';
import { recognitionCandidates, recognitionNumberShape, recognizeAll, settleRecognition, type RecognitionOutcome } from './index.js';
import { recognitionAskedCarriers } from '../catalog/recognition.js';
import { outsideCountryLast } from '../testing/recognition.js';
import { IndeterminateError, NoHistoryError, UpstreamHttpError } from '../errors/index.js';

const outcome = (carrier: string, status: RecognitionOutcome['status'], extra: Partial<RecognitionOutcome> = {}): RecognitionOutcome => ({
  carrier, status, needsInput: null, preferred: false, lastActivityAt: null, ...extra,
});
const now = new Date('2026-09-10T12:00:00Z');

describe('recognition candidates', () => {
  it.each(['200000000001', '200000000001034'])('asks J&T Cargo over HTTP for an ambiguous supported identifier: %s', number => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates(number)).toContainEqual({ carrier: 'j-and-t-cargo', needsInput: null, preferred: false });
    expect(recognitionAskedCarriers(number)).toContain('j-and-t-cargo');
    expect(recognitionCandidates(number, { phase: 'browser' }).map(({ carrier }) => carrier)).not.toContain('j-and-t-cargo');
  });

  it('orders eligible candidates by region without claiming ownership or changing detection', () => {
    const number = '60345678901231';
    const detected = detectCarrierMatch(number);
    const baseline = recognitionCandidates(number);
    const local = recognitionCandidates(number, { countryHint: ' gb ' });
    expect(local.slice(0, 2).map(({ carrier }) => carrier)).toEqual(['dpd-uk', 'dhl-ecommerce-uk']);
    // DPD UK is asked about fourteen digits outside its ranges only for a lookup from Britain.
    expect(baseline.map(({ carrier }) => carrier)).not.toContain('dpd-uk');
    expect(local.map(({ carrier }) => carrier).filter((carrier) => carrier !== 'dpd-uk').sort()).toEqual(baseline.map(({ carrier }) => carrier).sort());
    expect(detectCarrierMatch(number)).toEqual(detected);
    expect(recognitionAskedCarriers(number, { countryHint: 'GB' })).toContain('dhl-ecommerce-uk');
    expect(recognitionCandidates(number, { countryHint: 'United Kingdom' })).toEqual(baseline);
    // A code that names no served country orders nothing, but DPD Poland's, SEUR's and Chronopost's fourteen digits
    // stay in their countries: they are asked after the others. DPD Austria and DPD UK are asked about them only in
    // their countries.
    const elsewhere = recognitionCandidates(number, { countryHint: 'XX' });
    const gated = ['dpd-pl', 'seur', 'chronopost'];
    const others = (candidates: typeof baseline) => candidates.filter(({ carrier }) => !gated.includes(carrier));
    expect(others(elsewhere)).toEqual(others(baseline));
    for (const carrier of gated) {
      expect(elsewhere.find((candidate) => candidate.carrier === carrier)).toMatchObject({ outsideCountry: true, lastResort: true });
    }
    expect(elsewhere.map(({ carrier }) => carrier)).not.toContain('dpd-at');
    expect(elsewhere.map(({ carrier }) => carrier)).not.toContain('dpd-uk');
    expect(recognitionCandidates(number, { countryHint: 'AT' }).find(({ carrier }) => carrier === 'dpd-at'))
      .toEqual({ carrier: 'dpd-at', needsInput: null, preferred: false, countryMatch: 'home' });
    expect(recognitionCandidates('1Z999AA10123456784', { countryHint: 'GB', priorities: { dpd: 1e6 } })).toEqual([]);
  });

  it('asks GLS Poland and GLS Austria about 11 digits with the others only for a caller in their country', () => {
    // Synthetic: the GLS group's 11-digit layout names no network. The number also passes DHL
    // eCommerce Poland's check, which puts it first.
    const number = '12345678900';
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(number).candidates).toEqual(expect.arrayContaining(['gls-at', 'gls-pl']));
    expect(recognitionAskedCarriers(number)).toEqual(['dhl-ecommerce-pl', 'gls-fr', 'gls-de', 'gls-ch', 'postlogistics']);
    expect(recognitionAskedCarriers(number, { countryHint: 'PL' })).toContain('gls-pl');
    expect(recognitionAskedCarriers(number, { countryHint: 'AT' })[0]).toBe('gls-at');
    // Elsewhere they come after every other candidate, never beside them.
    for (const country of [undefined, 'DE', 'CH', 'FR', 'CZ', 'GB']) {
      for (const network of ['gls-pl', 'gls-at']) expect(outsideCountryLast(number, network, { countryHint: country }), country).toBe(true);
    }
  });

  it('asks the GLS network of the caller\'s country before GLS Germany, where a number from 46 comes from', () => {
    // Synthetic, with GLS's check digit: every GLS network knows such a number.
    const number = '469899999847';
    for (const [country, own] of [['FR', 'gls-fr'], ['AT', 'gls-at'], ['CH', 'gls-ch'], ['PL', 'gls-pl']] as const) {
      expect(recognitionAskedCarriers(number, { countryHint: country }).slice(0, 2), country).toEqual([own, 'gls-de']);
      const known = recognitionCandidates(number, { countryHint: country }).filter(({ carrier }) => [own, 'gls-de'].includes(carrier))
        .map(({ carrier, ...rest }) => outcome(carrier, 'known', rest));
      expect(settleRecognition(known, now), country).toEqual({ carrier: own, choices: [] });
    }
    for (const country of [undefined, 'DE', 'IT', 'US']) expect(recognitionAskedCarriers(number, { countryHint: country })[0]).toBe('gls-de');
    // A French Track ID stays GLS France's first: the group's other networks need not know it.
    expect(recognitionAskedCarriers('00A1B2C3', { countryHint: 'CH' })[0]).toBe('gls-fr');
  });

  it('asks GLS Poland and GLS Austria about the 12-digit form with the others only for a caller in their country', () => {
    // Synthetic: the same parcel number printed with its GLS check digit. A Polish or Austrian
    // caller's network is asked first and tracks without the postcode GLS Germany requires.
    const number = '123459999981';
    for (const network of ['gls-at', 'gls-pl']) expect(detectCarrierMatch(number).candidates).toContain(network);
    expect(recognitionAskedCarriers(number, { countryHint: 'PL' })[0]).toBe('gls-pl');
    expect(recognitionAskedCarriers(number, { countryHint: 'AT' })[0]).toBe('gls-at');
    expect(settleRecognition([outcome('gls-pl', 'known', { countryMatch: 'home' }), outcome('gls-de', 'known', { needsInput: 'postcode' }),
      outcome('gls-ch', 'known', { needsInput: 'postcode' })], now)).toEqual({ carrier: 'gls-pl', choices: [] });
    const elsewhere = recognitionAskedCarriers(number);
    expect(elsewhere.slice(0, 3)).toEqual(['gls-fr', 'gls-de', 'gls-ch']);
    for (const country of ['DE', 'CH', 'FR', 'CZ', 'GB']) {
      for (const network of ['gls-pl', 'gls-at']) expect(outsideCountryLast(number, network, { countryHint: country }), country).toBe(true);
    }
    // A twelfth digit that fails the GLS check is no GLS number.
    for (const network of ['gls-at', 'gls-pl']) expect(detectCarrierMatch('123456789012').candidates).not.toContain(network);
  });

  it('asks Colis Privé with the others only for a caller in France, Belgium or Luxembourg, or one with no country', () => {
    // Synthetic: twelve characters and a French or Belgian postcode, a shape carriers everywhere print.
    for (const number of ['12345678901275001', 'AB123456789075001', '123456789012B1000']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('colis-prive');
      for (const countryHint of [undefined, 'FR', 'BE', 'LU']) {
        const candidate = recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'colis-prive');
        expect(candidate?.lastResort, `${number} ${countryHint}`).toBeUndefined();
      }
      for (const countryHint of ['DE', 'CH', 'US', 'PT']) {
        expect(outsideCountryLast(number, 'colis-prive', { countryHint }), `${number} ${countryHint}`).toBe(true);
      }
    }
  });

  it('does not ask Colis Privé about its number without the postcode, which its page needs', () => {
    for (const number of ['AB1234567890', '123456789012']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('colis-prive');
      for (const countryHint of [undefined, 'FR', 'BE', 'LU']) {
        expect(recognitionCandidates(number, { countryHint }).map(({ carrier }) => carrier), `${number} ${countryHint}`).not.toContain('colis-prive');
      }
    }
  });

  it('asks Econt about 13 digits with the others only for a caller in Bulgaria', () => {
    // Synthetic: every Econt shipment number is thirteen digits, a run carriers elsewhere print too.
    const number = '2000000000001';
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(number).candidates).toContain('econt');
    expect(recognitionAskedCarriers(number, { countryHint: 'BG' })[0]).toBe('econt');
    for (const country of [undefined, 'RO', 'ES', 'KR', 'CL', 'UA']) {
      expect(outsideCountryLast(number, 'econt', { countryHint: country }), country).toBe(true);
      expect(recognitionAskedCarriers(number, { countryHint: country }), country).not.toContain('econt');
    }
    for (const nearMiss of ['200000000001', '20000000000012', 'A200000000001']) {
      expect(detectCarrierMatch(nearMiss).candidates ?? [], nearMiss).not.toContain('econt');
    }
  });

  it('asks Bosta about ten digits only for a lookup from Egypt or Saudi Arabia, after every other carrier', () => {
    // Public samples of its numbers.json, which its tracker knows.
    for (const number of ['9732637744', '6825760892']) {
      expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
      for (const countryHint of ['EG', 'SA']) {
        const asked = recognitionCandidates(number, { countryHint });
        expect(asked.map(({ carrier }) => carrier).indexOf('bosta'), `${number} ${countryHint}`).toBe(asked.length - 1);
        expect(asked.length).toBeGreaterThan(1);
        expect(asked.at(-1)).toMatchObject({ lastResort: true });
      }
      for (const countryHint of [undefined, 'AE', 'FR', 'US']) {
        expect(recognitionCandidates(number, { countryHint }).map(({ carrier }) => carrier), `${number} ${countryHint}`).not.toContain('bosta');
      }
    }
    // Its older eight digits, and nine, which no sample of it has, are not offered.
    for (const number of ['64666798', '123456789', '0123456789']) expect(detectCarrierMatch(number).candidates, number).not.toContain('bosta');
  });

  it("settles a JS Express waybill without its J on JS Express when iMile knows it too, and on iMile when JS Express doesn't answer", () => {
    expect(recognitionCandidates('SEZZ9999999901YQ')).toEqual(expect.arrayContaining([expect.objectContaining({ carrier: 'js-express', origin: true })]));
    expect(settleRecognition([outcome('js-express', 'known', { origin: true }), outcome('imile', 'known')], now)).toEqual({ carrier: 'js-express', choices: [] });
    expect(settleRecognition([outcome('js-express', 'failed', { origin: true }), outcome('imile', 'known')], now)).toEqual({ carrier: 'imile', choices: [] });
  });

  it('asks 4PX and Emile about Emile\'s sixteen-digit barcodes, prefers neither and settles on 4PX when both know one', () => {
    // Synthetic: Emile's barcode, which most often only Emile knows; on a parcel 4PX hands over, 4PX's feed holds the whole journey.
    const number = 'EM9999999999999980CA';
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: [] });
    expect(recognitionCandidates(number, { countryHint: 'CA' })).toEqual([
      { carrier: 'emile', needsInput: null, preferred: false, countryMatch: 'home' },
      { carrier: 'four-px', needsInput: null, preferred: false, origin: true },
    ]);
    for (const country of [undefined, 'CN']) expect(recognitionAskedCarriers(number, { countryHint: country })).toEqual(['four-px', 'emile']);
    expect(settleRecognition([outcome('four-px', 'known', { origin: true }), outcome('emile', 'known', { countryMatch: 'home' })], now))
      .toEqual({ carrier: 'four-px', choices: [] });
    // 4PX missing the number, or not answering, leaves the parcel to Emile.
    for (const status of ['unknown', 'failed'] as const) {
      expect(settleRecognition([outcome('four-px', status, { origin: true }), outcome('emile', 'known')], now)).toEqual({ carrier: 'emile', choices: [] });
    }
    // Twelve digits stay Emile's alone, and Canada Post's EMS items keep nine.
    expect(recognitionAskedCarriers('EM000000000001CA')).toEqual(['emile']);
    expect(detectCarrierMatch('EM123456785CA')).toMatchObject({ carrier: 'canada-post', confidence: 'high' });
    for (const near of ['EM000000000000001CA', 'EM00000000000000001CA', 'EM0000000000000001US', 'EE0000000000000001CA']) {
      expect(detectCarrierMatch(near).candidates, near).not.toContain('four-px');
      expect(detectCarrierMatch(near).candidates, near).not.toContain('emile');
    }
  });

  it('asks Vinted Go beside GLS about a GLS parcel number, and settles on Vinted Go when both know one', () => {
    // Synthetic: eleven digits and their GLS check digit. GLS shows the scans only with the postcode of the locker or shop.
    const number = '123459999981';
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates(number, { countryHint: 'DE' }).find(({ carrier }) => carrier === 'vinted-go'))
      .toMatchObject({ needsInput: null, preferred: false, origin: true });
    for (const country of [undefined, 'BE', 'CH', 'DE', 'FR', 'NL', 'US']) {
      expect(recognitionAskedCarriers(number, { countryHint: country }), country).toEqual(expect.arrayContaining(['gls-de', 'vinted-go']));
    }
    const vintedGo = outcome('vinted-go', 'known', { origin: true });
    const gls = [outcome('gls-de', 'known', { needsInput: 'postcode', countryMatch: 'home' }), outcome('gls-ch', 'known', { needsInput: 'postcode' })];
    expect(settleRecognition([...gls, vintedGo], now)).toEqual({ carrier: 'vinted-go', choices: [] });
    // The parcels GLS delivers itself stay GLS's.
    for (const status of ['unknown', 'failed'] as const) {
      expect(settleRecognition([...gls, { ...vintedGo, status }], now)).toEqual({ carrier: 'gls-de', choices: [] });
    }
    // Eleven digits, and twelve that fail the GLS check, are not offered.
    for (const near of ['12345999998', '123456789012']) expect(detectCarrierMatch(near).candidates, near).not.toContain('vinted-go');
  });

  it('asks La Poste beside DPD about the numbers DPD gives Colissimo parcels, and settles on La Poste when both know one', () => {
    // Synthetic: DPD's depot, 68 for La Poste's CB numbers, and the eight digits of La Poste's own number.
    const number = '11706800000001';
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionCandidates(number, { countryHint: 'BE' }).find(({ carrier }) => carrier === 'la-poste')).toMatchObject({ preferred: false, origin: true });
    for (const country of [undefined, 'BE', 'SK', 'FR']) expect(recognitionAskedCarriers(number, { countryHint: country }), country).toContain('la-poste');
    const laPoste = outcome('la-poste', 'known', { origin: true }), dpd = outcome('dpd-be', 'known', { countryMatch: 'home' });
    expect(settleRecognition([laPoste, dpd], now)).toEqual({ carrier: 'la-poste', choices: [] });
    expect(settleRecognition([{ ...laPoste, status: 'unknown' }, dpd], now)).toEqual({ carrier: 'dpd-be', choices: [] });
    for (const near of ['11606800000001', '11707000000001', '1170680000001', '01706800000001']) expect(detectCarrierMatch(near).candidates, near).not.toContain('la-poste');
  });

  it('leaves a ten-digit number DHL Express and ACS both know to the user, since the check digit backs neither', () => {
    // Synthetic: ACS's vouchers carry DHL Express's check digit, the first nine digits modulo 7.
    const number = '2718281823';
    const candidates = recognitionCandidates(number, { countryHint: 'GR' });
    expect(candidates.find(({ carrier }) => carrier === 'dhl-express')?.checkDigitPeers)
      .toEqual(expect.arrayContaining(['acs-courier', 'geniki-taxydromiki']));
    expect(candidates.find(({ carrier }) => carrier === 'dhl-express')?.checkDigitPeers).not.toContain('box-now');
    expect(candidates.find(({ carrier }) => carrier === 'acs-courier')).not.toHaveProperty('checkDigitPeers');
    expect(recognitionAskedCarriers(number, { countryHint: 'GR' })).toEqual(expect.arrayContaining(['dhl-express', 'acs-courier']));
    const dhlExpress = outcome('dhl-express', 'known', { preferred: true, checkDigitPeers: ['acs-courier', 'geniki-taxydromiki'] });
    const acs = outcome('acs-courier', 'known', { countryMatch: 'home' });
    expect(settleRecognition([dhlExpress, acs], now)).toEqual({ choices: ['dhl-express', 'acs-courier'] });
    expect(settleRecognition([dhlExpress, { ...acs, status: 'unknown' }], now)).toEqual({ carrier: 'dhl-express', choices: [] });
    expect(settleRecognition([{ ...dhlExpress, status: 'unknown' }, acs], now)).toEqual({ carrier: 'acs-courier', choices: [] });
    // Against a carrier whose number passes no check of its own, the check digit still settles.
    expect(settleRecognition([dhlExpress, outcome('box-now', 'known', { countryMatch: 'home' })], now))
      .toEqual({ carrier: 'dhl-express', choices: [] });
    // A number that fails the check is not offered to ACS.
    expect(recognitionCandidates('2718281824', { countryHint: 'GR' }).map(({ carrier }) => carrier)).not.toContain('acs-courier');
  });

  it('keeps direct hints and number evidence ahead of weak ordering hints', () => {
    expect(recognitionCandidates('06080000000002', { countryHint: 'GB', priorities: { 'dpd-uk': 1e6 } })[0]?.carrier).toBe('dpd');
    expect(recognitionCandidates('06080000000002', { hint: 'brt', countryHint: 'GB' })[0]?.carrier).toBe('brt');
    expect(recognitionCandidates('06080000000002', { hint: 'seur', countryHint: 'ES' })[0]?.carrier).toBe('seur');
    const shadowed = recognitionCandidates('10009999999980', { countryHint: 'CH', priorities: { dpd: 1e6 } });
    expect(shadowed.map(({ carrier }) => carrier)).not.toContain('dpd');
  });

  it('uses finite aggregate priorities within the eligible catalog and preserves phase boundaries', () => {
    const number = '12345678901231';
    expect(recognitionCandidates(number, { priorities: { brt: 20, seur: 10, ups: 1e6 } }).map(({ carrier }) => carrier).slice(0, 2)).toEqual(['brt', 'seur']);
    expect(recognitionCandidates(number, { priorities: { ciblex: NaN, seur: Infinity, brt: -10 } })).toEqual(recognitionCandidates(number));
    expect(recognitionCandidates(number, { countryHint: 'GB', priorities: { ciblex: 1e6 } })[0]?.carrier).toBe('dpd-uk');
    expect(recognitionCandidates('000000000011', { countryHint: 'US', priorities: { fedex: 1e6 } }).map(({ carrier }) => carrier)).not.toContain('fedex');
    expect(recognitionCandidates('000000000011', { phase: 'browser', countryHint: 'US', priorities: { fedex: 1 } }).map(({ carrier }) => carrier)).toEqual(['fedex']);
  });

  it('retains only character classes and run lengths in aggregate shapes', () => {
    expect(recognitionNumberShape('ab 123.456-789 xy')).toBe('A2D9A2');
    expect(recognitionNumberShape('00000000000001')).toBe('D14');
    expect(recognitionNumberShape('ABCDEF')).toBe('A6');
    expect(recognitionNumberShape('ABC')).toBeUndefined();
    expect(recognitionNumberShape('1234?')).toBeUndefined();
    expect(recognitionNumberShape('1'.repeat(41))).toBeUndefined();
  });

  it('keeps the carriers that can answer, hint first, then number evidence, then popularity', () => {
    // Hermes's check digit passes, which puts Hermes ahead of popularity alone. Jadlog's run of digits is other
    // carriers' outside Brazil: it comes last, flagged. Delhivery and Ciblex are asked about such runs only for a
    // lookup from India or France: Ciblex's fourteen digits are DPD's too, so it comes last there.
    const candidates = recognitionCandidates('12345678901231');
    expect(candidates.map((candidate) => candidate.carrier)).toEqual(['hermes-de', 'russian-post', 'hermes-at', 'dpd-be', 'dpd', 'dpd-nl', 'dpd-de', 'chronopost', 'seur', 'brt', 'dpd-group', 'dpd-fr', 'dpd-pl', 'dpd-hu', 'jadlog']);
    expect(candidates.filter((candidate) => candidate.outsideCountry).map((candidate) => candidate.carrier)).toEqual(['jadlog']);
    // In Brazil, Jadlog is asked with the others; Delhivery, named by the hint, is asked among the last resorts, and
    // Russian Post, Chronopost, SEUR and DPD Poland join it for fourteen digits outside their countries or ranges.
    // DPD UK and DPD Portugal are asked about those only in their countries.
    const brazil = recognitionCandidates('12345678901231', { countryHint: 'BR', hint: 'delhivery' });
    expect(brazil.find((candidate) => candidate.carrier === 'jadlog')).toMatchObject({ countryMatch: 'home' });
    expect(brazil.find((candidate) => candidate.carrier === 'jadlog')?.outsideCountry).toBeUndefined();
    expect(brazil.filter(({ lastResort }) => lastResort).map(({ carrier }) => carrier)).toEqual(['delhivery', 'russian-post', 'chronopost', 'seur', 'dpd-pl']);
    expect(brazil.find(({ carrier }) => carrier === 'delhivery'))
      .toEqual({ carrier: 'delhivery', needsInput: null, preferred: false, outsideCountry: true, lastResort: true });
    expect(recognitionCandidates('06080000000002')).toEqual([
      { carrier: 'dpd', needsInput: null, preferred: true },
      { carrier: 'dpd-be', needsInput: null, preferred: false },
      { carrier: 'dpd-nl', needsInput: null, preferred: false },
      { carrier: 'dpd-de', needsInput: null, preferred: false },
      { carrier: 'chronopost', needsInput: null, preferred: false },
      { carrier: 'seur', needsInput: null, preferred: false },
      { carrier: 'brt', needsInput: null, preferred: false },
      { carrier: 'dpd-group', needsInput: null, preferred: false },
      { carrier: 'dpd-fr', needsInput: null, preferred: false },
      { carrier: 'dpd-pl', needsInput: null, preferred: false },
      { carrier: 'dpd-hu', needsInput: null, preferred: false },
      { carrier: 'jadlog', needsInput: null, preferred: false, outsideCountry: true, lastResort: true },
    ]);
    expect(recognitionCandidates('06080000000002', { countryHint: 'FR' }).filter(({ lastResort }) => lastResort).map(({ carrier }) => carrier))
      .toEqual(['ciblex', 'seur', 'jadlog', 'dpd-pl']);
    const inside = (number: string, options = {}) => recognitionCandidates(number, options).filter(({ lastResort }) => !lastResort);
    expect(inside('12345678901', { hint: 'gls-de' })).toEqual([
      { carrier: 'gls-de', needsInput: null, preferred: false },
      { carrier: 'gls-fr', needsInput: null, preferred: false },
      { carrier: 'gls-ch', needsInput: null, preferred: false },
      { carrier: 'postlogistics', needsInput: null, preferred: false },
    ]);
    expect(inside('06080000000002', { skip: (carrier: string) => carrier === 'dpd' }).map((candidate) => candidate.carrier))
      .toEqual(['dpd-be', 'dpd-nl', 'dpd-de', 'chronopost', 'seur', 'brt', 'dpd-group', 'dpd-fr', 'dpd-pl', 'dpd-hu']);
    // A selected carrier needs no recognition.
    expect(recognitionCandidates('1Z999AA10123456784')).toEqual([]);
    // A DPD France depot: DPD France reads DPD's group service for it, which says
    // which unit sent the parcel, and DPD Switzerland's or DPD Germany's group-wide
    // answer would file its parcel under the wrong network.
    expect(inside('10009999999980').map((candidate) => candidate.carrier)).toEqual(['dpd-fr', 'seur', 'brt', 'anteraja']);
  });

  it('asks GLS France, then GLS Germany, then GLS Switzerland about a GLS number', () => {
    // GLS's group overview answers for every network's parcels alike, so GLS
    // Germany and GLS Switzerland always agree; GLS France answers only its own.
    for (const number of ['12345678901', '123459999981', 'AB12CD34']) {
      expect(recognitionAskedCarriers(number).slice(0, 3)).toEqual(['gls-fr', 'gls-de', 'gls-ch']);
    }
    expect(recognitionAskedCarriers('ABCDEF')).toEqual(['gls-de', 'gls-ch']);
    // A caller's country puts its network first, and marks it for settling.
    expect(recognitionAskedCarriers('12345678901', { countryHint: 'CH' })[0]).toBe('gls-ch');
    const marks = (countryHint?: string) => Object.fromEntries(recognitionCandidates('12345678901', { countryHint })
      .filter(({ carrier }) => carrier.startsWith('gls-')).map(({ carrier, countryMatch }) => [carrier, countryMatch]));
    expect(marks('ch')).toEqual({ 'gls-ch': 'home', 'gls-de': undefined, 'gls-fr': undefined });
    expect(marks('LI')).toEqual({ 'gls-ch': 'served', 'gls-de': undefined, 'gls-fr': undefined });
    expect(marks('PL')).toEqual({ 'gls-pl': 'home', 'gls-at': undefined, 'gls-ch': undefined, 'gls-de': undefined, 'gls-fr': undefined });
    expect(marks('AT')).toEqual({ 'gls-at': 'home', 'gls-pl': undefined, 'gls-ch': undefined, 'gls-de': undefined, 'gls-fr': undefined });
    expect(marks()).toEqual({ 'gls-ch': undefined, 'gls-de': undefined, 'gls-fr': undefined });
    expect(marks('XX')).toEqual(marks());
  });

  it('only suggests a carrier for a number its recognition cannot answer', () => {
    // Saia's check digit passes, but Saia's reply binds only the eleven digits before it.
    const number = '900000000005';
    expect(detectCarrierMatch(number).candidates).toContain('saia');
    for (const options of [{}, { hint: 'saia' }, { countryHint: 'US', priorities: { saia: 1e6 } }]) {
      expect(recognitionCandidates(number, options).map(({ carrier }) => carrier)).not.toContain('saia');
    }
    // TIPSA's lookup needs its full 22-digit reference, so ten digits are not offered to it.
    expect(detectCarrierMatch('1234567890').candidates).not.toContain('tipsa');
    expect(recognitionCandidates('1234567890', { hint: 'tipsa' }).map(({ carrier }) => carrier)).not.toContain('tipsa');
    expect(recognitionCandidates('0123450123451234567890').map(({ carrier }) => carrier)).toContain('tipsa');
    // bpost documents its numeric barcodes with their 3232 and 3299 prefixes; other runs of 24 digits stay a suggestion.
    expect(detectCarrierMatch('000000000000000000000001').candidates).toContain('bpost');
    expect(detectCarrierMatch('000000000000000001').candidates ?? []).not.toContain('bpost');
    for (const number of ['000000000000000001', '000000000000000000000001']) {
      expect(recognitionCandidates(number, { hint: 'bpost', countryHint: 'BE' }).map(({ carrier }) => carrier), number).not.toContain('bpost');
    }
  });

  it('asks Speedy first for its 63 series and only suggests it for the rest of its 6 series', () => {
    // No other carrier's public eleven digits start 63, so Speedy leads wherever the lookup comes from.
    expect(detectCarrierMatch('63000000001')).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['speedy'] });
    for (const countryHint of [undefined, 'BG', 'DE', 'CZ', 'GB']) {
      expect(recognitionCandidates('63000000001', { countryHint })[0]?.carrier, countryHint).toBe('speedy');
    }
    // GLS, PPL and Japan Post numbers appear elsewhere in the 6 series, where Speedy is only a suggestion. Recognition
    // does not ask it there, even from Bulgaria: its request meets the tracker's check, and no browser read follows.
    expect(detectCarrierMatch('60600000001')).toMatchObject({ confidence: 'low', preferred: [] });
    expect(detectCarrierMatch('60600000001').candidates).toContain('speedy');
    for (const countryHint of [undefined, 'BG', 'RO', 'MD', 'DE']) {
      expect(recognitionCandidates('60600000001', { countryHint }).map(({ carrier }) => carrier), countryHint).not.toContain('speedy');
      expect(recognitionCandidates('60600000001', { countryHint, phase: 'browser' }).map(({ carrier }) => carrier), countryHint).not.toContain('speedy');
    }
    expect(recognitionCandidates('68200000001', { countryHint: 'DE' })[0]?.carrier).toBe('gls-de');
    expect(recognitionCandidates('60100000001', { countryHint: 'CZ' })[0]?.carrier).toBe('ppl');
    // Palletways' consignment IDs run in the 600 series, and Speedy's other first digits stay unclaimed.
    for (const number of ['60000000001', '51900000001', '73000000001']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('speedy');
    }
  });

  it('can ask bpost about an ambiguous numeric barcode without a recipient postcode', () => {
    expect(recognitionCandidates('323200000000000000000001')).toEqual(expect.arrayContaining([
      { carrier: 'bpost', needsInput: null, preferred: true },
    ]));
  });

  it('confirms direct postal candidates before the unknown-postal fallback', () => {
    // Finnish issuance is number evidence for a lookup, not proof of delivery.
    expect(detectCarrierMatch('CE123456785FI')).toMatchObject({ carrier: 'intl-post', confidence: 'high' });
    expect(recognitionCandidates('ce 123.456-785 fi')).toEqual([
      { carrier: 'posti', needsInput: null, preferred: true },
      { carrier: 'chronopost', needsInput: null, preferred: false },
    ]);
    expect(recognitionCandidates('RA123456785IR')).toEqual([
      { carrier: 'chronopost', needsInput: null, preferred: false },
    ]);
    expect(recognitionCandidates('CE123456785FI', { hint: 'chronopost' }).map(({ carrier }) => carrier))
      .toEqual(['chronopost', 'posti']);
    expect(recognitionCandidates('CE123456785FI', { skip: (carrier) => carrier === 'posti' }).map(({ carrier }) => carrier))
      .toEqual(['chronopost']);
  });

  it('does not infer Posti from a failed postal checksum or probe a known direct postal carrier', () => {
    expect(recognitionCandidates('CE123456789FI').map(({ carrier }) => carrier)).not.toContain('posti');
    // A failed check digit under another post's suffix is a mistyped number:
    // Chronopost's own codes without one keep its prefixes or suffixes.
    expect(recognitionCandidates('CE123456789FI')).toEqual([]);
    expect(recognitionCandidates('RA999999987CH')).toEqual([]);
  });
});

describe('asking carriers', () => {
  it('keeps browser checks separate from HTTP checks', () => {
    expect(recognitionCandidates('000000000011').map(({ carrier }) => carrier)).not.toContain('fedex');
    expect(recognitionCandidates('000000000011', { phase: 'browser' }).map(({ carrier }) => carrier)).toEqual(['fedex']);
    expect(recognitionCandidates('33879999999999980', { phase: 'browser' }).map(({ carrier }) => carrier)).toEqual(['dhl-ecommerce']);
  });
  it('aborts callbacks at the deadline and on caller cancellation', async () => {
    let seen: AbortSignal | undefined;
    const candidates = recognitionCandidates('000000000011', { phase: 'browser' });
    const outcomes = await recognizeAll(candidates, async (_carrier, context) => {
      seen = context.signal;
      return new Promise(() => undefined);
    }, 10);
    expect(seen?.aborted).toBe(true);
    expect(outcomes[0]?.status).toBe('failed');
    const controller = new AbortController();
    const request = recognizeAll(candidates, async (_carrier, context) => {
      seen = context.signal;
      return new Promise(() => undefined);
    }, 10_000, controller.signal);
    controller.abort();
    await expect(request).rejects.toThrow();
    expect(seen?.aborted).toBe(true);
  });
  it('gives Yunda’s slider check its own longer budget, and the batch’s other carriers the caller’s', async () => {
    vi.useFakeTimers();
    try {
      const candidates = ['yunda', 'brt', 'ozon-logistics'].map((carrier) => ({ carrier, needsInput: null, preferred: false }));
      const answerAfter: Record<string, number> = { yunda: 5_000, brt: 4_000, 'ozon-logistics': 1_000 };
      const budgets: Record<string, number | undefined> = {};
      const answered = recognizeAll(candidates, async (carrier, context) => {
        budgets[carrier] = context.budgetMs;
        return new Promise((resolve) => setTimeout(() => resolve({ known: carrier !== 'ozon-logistics' }), answerAfter[carrier]));
      }, 3_000);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(budgets).toEqual({ yunda: 6_000, brt: 3_000, 'ozon-logistics': 3_000 });
      // BRT's answer comes after its three seconds and counts for nothing.
      expect((await answered).map(({ carrier, status }) => [carrier, status])).toEqual([['yunda', 'known'], ['brt', 'failed'], ['ozon-logistics', 'unknown']]);

      let settled = false;
      const hung = recognizeAll(candidates.slice(0, 2), async () => new Promise(() => undefined), 3_000).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await hung).map(({ status }) => status)).toEqual(['failed', 'failed']);
      // A batch without Yunda ends at the caller's budget.
      settled = false;
      const short = recognizeAll(candidates.slice(1), async () => new Promise(() => undefined), 3_000).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(settled).toBe(true);
      await short;
    } finally {
      vi.useRealTimers();
    }
  });
  it('asks all at once and treats a failure or a late answer as no answer', async () => {
    const started: string[] = [];
    const outcomes = await recognizeAll(recognitionCandidates('12345678901231').filter(({ lastResort }) => !lastResort), async (carrier) => {
      started.push(carrier);
      if (carrier === 'dpd') return { known: true, lastActivityAt: '2026-09-09T08:00:00Z' };
      if (carrier === 'hermes-de') throw new Error('upstream down');
      if (carrier === 'seur' || carrier === 'brt') return { known: false };
      return new Promise(() => undefined);
    }, 20);
    expect(started).toEqual(['hermes-de', 'russian-post', 'hermes-at', 'dpd-be', 'dpd', 'dpd-nl', 'dpd-de', 'chronopost', 'seur', 'brt', 'dpd-group', 'dpd-fr', 'dpd-pl', 'dpd-hu']);
    expect(outcomes.map(({ carrier, status }) => [carrier, status])).toEqual([
      ['hermes-de', 'failed'], ['russian-post', 'failed'], ['hermes-at', 'failed'], ['dpd-be', 'failed'], ['dpd', 'known'], ['dpd-nl', 'failed'], ['dpd-de', 'failed'], ['chronopost', 'failed'], ['seur', 'unknown'], ['brt', 'unknown'], ['dpd-group', 'failed'], ['dpd-fr', 'failed'], ['dpd-pl', 'failed'], ['dpd-hu', 'failed'],
    ]);
    expect(outcomes[4]!.lastActivityAt).toBe('2026-09-09T08:00:00Z');
  });
  it('says why a check failed when it threw a carrier error, and nothing for a late answer', async () => {
    const outcomes = await recognizeAll(recognitionCandidates('12345678901231', { countryHint: 'FR' }), async (carrier) => {
      if (carrier === 'ciblex') throw new NoHistoryError('Ciblex', undefined, { reason: 'portal_not_found' });
      if (carrier === 'brt') throw new Error('direct failed', { cause: new IndeterminateError('BRT', undefined, { reason: 'portal_not_found' }) });
      if (carrier === 'seur') throw new UpstreamHttpError('SEUR', 503);
      if (carrier === 'dpd') throw new Error('upstream down');
      return new Promise(() => undefined);
    }, 20);
    const failures = Object.fromEntries(outcomes.map(({ carrier, status, failure }) => [carrier, [status, failure]]));
    expect(failures.ciblex).toEqual(['failed', { kind: 'indeterminate', reason: 'portal_not_found' }]);
    expect(failures.brt).toEqual(['failed', { kind: 'indeterminate', reason: 'portal_not_found' }]);
    expect(failures.seur).toEqual(['failed', { kind: expect.any(String) }]);
    expect(failures.dpd).toEqual(['failed', undefined]);
    expect(failures['hermes-de']).toEqual(['failed', undefined]);
  });
});

describe('a number one letter slip away from forwarders\' waybills', () => {
  const typed = 'YD9999999970YQ';
  const day = '2026-09-09T08:00:00Z';
  const candidates = recognitionCandidates(typed, { repairs: true });
  const known = { known: true, lastActivityAt: day };
  const ask = async (answers: Record<string, () => Promise<{ known: boolean; lastActivityAt?: string }>>, asked = candidates) => {
    const outcomes = await recognizeAll(asked, async (carrier) => answers[carrier]!(), 1_000);
    return { statuses: Object.fromEntries(outcomes.map(({ carrier, status }) => [carrier, status])), settled: settleRecognition(outcomes, now) };
  };

  it('offers the forwarders only when asked for, over HTTP, and never names them to the Add sheet', () => {
    expect(candidates).toEqual([
      { carrier: 'yusuda', needsInput: null, preferred: false, repaired: { number: 'SYD9999999970YQ', of: 2 } },
      { carrier: 'ydh', needsInput: null, preferred: false, repaired: { number: 'YDH9999999970YQ', of: 2 } },
    ]);
    expect(recognitionCandidates(typed)).toEqual([]);
    expect(recognitionAskedCarriers(typed)).toEqual([]);
    expect(recognitionCandidates(typed, { repairs: true, phase: 'browser' })).toEqual([]);
    expect(recognitionCandidates(typed, { repairs: true, skip: (carrier) => carrier === 'ydh' }).map(({ carrier }) => carrier)).toEqual(['yusuda']);
    // A number a carrier's rule takes is asked about as typed.
    expect(recognitionCandidates('SEJEB9999999970YQ', { repairs: true })).toEqual(recognitionCandidates('SEJEB9999999970YQ'));
  });
  it('settles on the only one that knows its waybill', async () => {
    await expect(ask({ yusuda: async () => known, ydh: async () => ({ known: false }) }))
      .resolves.toEqual({ statuses: { yusuda: 'known', ydh: 'unknown' }, settled: { carrier: 'yusuda', choices: [] } });
  });
  it('takes none when both know theirs, not even one whose parcel is old', async () => {
    for (const lastActivityAt of [day, '2025-01-09T08:00:00Z']) {
      await expect(ask({ yusuda: async () => known, ydh: async () => ({ known: true, lastActivityAt }) }))
        .resolves.toEqual({ statuses: { yusuda: 'unknown', ydh: 'unknown' }, settled: { choices: [] } });
    }
  });
  it('waits for the other when it failed or was not asked beside it', async () => {
    await expect(ask({ yusuda: async () => known, ydh: async () => { throw new UpstreamHttpError('YDH', 503); } }))
      .resolves.toEqual({ statuses: { yusuda: 'failed', ydh: 'failed' }, settled: { choices: [] } });
    await expect(ask({ yusuda: async () => known }, candidates.slice(0, 1)))
      .resolves.toEqual({ statuses: { yusuda: 'failed' }, settled: { choices: [] } });
  });
});

describe('settling on a carrier', () => {
  it('picks the only recent answer', () => {
    expect(settleRecognition([outcome('dpd', 'known'), outcome('ciblex', 'unknown'), outcome('hermes-de', 'failed')], now))
      .toEqual({ carrier: 'dpd', choices: [] });
    expect(settleRecognition([outcome('dpd', 'known', { lastActivityAt: '2026-01-02T00:00:00Z' }), outcome('ciblex', 'known')], now))
      .toEqual({ carrier: 'ciblex', choices: [] });
    expect(settleRecognition([outcome('dpd', 'unknown')], now)).toEqual({ choices: [] });
  });

  it('sets aside a finished parcel quiet a month, taken for a stranger\'s under a shared run of digits', () => {
    const finished = { finished: true, lastActivityAt: '2026-08-02T10:00:00Z' };
    expect(settleRecognition([outcome('dhl-freight', 'known', finished)], now)).toEqual({ choices: [] });
    expect(settleRecognition([outcome('dhl-freight', 'known', { lastActivityAt: '2026-08-02T10:00:00Z' })], now))
      .toEqual({ carrier: 'dhl-freight', choices: [] });
    expect(settleRecognition([outcome('dhl-freight', 'known', { ...finished, lastActivityAt: '2026-08-20T10:00:00Z' })], now))
      .toEqual({ carrier: 'dhl-freight', choices: [] });
  });

  it('settles on no carrier the evidence does not back while a backed one has not answered', () => {
    // Synthetic: DHL Express's check digit fits, DHL Express timed out, and DHL Freight knows the run of digits.
    const dhlExpress = outcome('dhl-express', 'failed', { preferred: true, checkDigitPeers: ['acs-courier', 'geniki-taxydromiki'] });
    const freight = outcome('dhl-freight', 'known', { lastActivityAt: '2026-09-09T08:00:00Z' });
    expect(settleRecognition([dhlExpress, freight], now)).toEqual({ choices: [] });
    expect(settleRecognition([{ ...dhlExpress, failure: { kind: 'upstream_http' } }, freight], now)).toEqual({ choices: [] });
    // An answer, or a failure saying the carrier holds nothing under the number, lets the other settle.
    expect(settleRecognition([{ ...dhlExpress, status: 'unknown' }, freight], now)).toEqual({ carrier: 'dhl-freight', choices: [] });
    for (const failure of [{ kind: 'not_found' }, { kind: 'invalid_input' }, { kind: 'input_required' }, { kind: 'carrier_unavailable', reason: 'portal_not_found' },
      { kind: 'indeterminate', reason: 'no_history' }, { kind: 'indeterminate', reason: 'webtrack_no_history' }]) {
      expect(settleRecognition([{ ...dhlExpress, failure }, freight], now), failure.kind).toEqual({ carrier: 'dhl-freight', choices: [] });
    }
    // So does a browser's answer after the HTTP check failed.
    expect(settleRecognition([dhlExpress, { ...dhlExpress, status: 'unknown' }, freight], now)).toEqual({ carrier: 'dhl-freight', choices: [] });
    // A carrier whose own check digit the preference shares is not held back, nor is a backed answer.
    expect(settleRecognition([dhlExpress, outcome('acs-courier', 'known', { countryMatch: 'home' })], now))
      .toEqual({ carrier: 'acs-courier', choices: [] });
    expect(settleRecognition([outcome('dpd', 'failed', { preferred: true }), outcome('dpd-uk', 'known', { preferred: true })], now))
      .toEqual({ carrier: 'dpd-uk', choices: [] });
    // One brand's networks wait too.
    expect(settleRecognition([outcome('dhl-express', 'failed', { preferred: true }),
      outcome('dhl-freight', 'known'), outcome('dhl', 'known')], now)).toEqual({ choices: [] });
  });
  it('takes an answer without a clock for one of unknown age, never for a recent one', () => {
    const recentScan = { lastActivityAt: '2026-09-09T08:00:00Z' };
    // A reused number: Happy-Post still knows its old label, dated on its local clock only.
    const oldLabel = { lastActivityLocal: '2026-03-02T09:00:00' };
    expect(settleRecognition([outcome('happy-post', 'known', oldLabel)], now)).toEqual({ choices: [] });
    expect(settleRecognition([outcome('happy-post', 'known', oldLabel), outcome('dpd-uk', 'known', recentScan)], now))
      .toEqual({ carrier: 'dpd-uk', choices: [] });
    // A label without any clock does not compete with a recent scan, and settles when it is the only answer.
    expect(settleRecognition([outcome('happy-post', 'known'), outcome('dpd-uk', 'known', recentScan)], now))
      .toEqual({ carrier: 'dpd-uk', choices: [] });
    expect(settleRecognition([outcome('happy-post', 'known'), outcome('dpd-uk', 'known', { lastActivityAt: '2026-01-02T00:00:00Z' })], now))
      .toEqual({ carrier: 'happy-post', choices: [] });
    // A local clock is recent while any zone can still read it inside the window, which ends on 12 July at noon UTC.
    expect(settleRecognition([outcome('happy-post', 'known', { lastActivityLocal: '2026-07-12T06:00:00' })], now))
      .toEqual({ carrier: 'happy-post', choices: [] });
    expect(settleRecognition([outcome('happy-post', 'known', { lastActivityAt: '2026-07-12T06:00:00Z' })], now)).toEqual({ choices: [] });
    expect(settleRecognition([outcome('happy-post', 'known', { lastActivityLocal: '2026-09-08T09:00:00' }), outcome('dpd-uk', 'known', recentScan)], now))
      .toEqual({ choices: ['happy-post', 'dpd-uk'] });
  });

  it('carries a local clock from the answer to the outcome', async () => {
    const [answer] = await recognizeAll([{ carrier: 'happy-post', needsInput: null, preferred: false }],
      async () => ({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-02T09:00:00' }), 1_000);
    expect(answer).toMatchObject({ status: 'known', lastActivityAt: null, lastActivityLocal: '2026-03-02T09:00:00' });
    expect(settleRecognition([answer!], now)).toEqual({ choices: [] });
  });

  it('prefers number evidence, then one brand\'s most common network, and otherwise lets the user choose', () => {
    expect(settleRecognition([outcome('dpd', 'known', { preferred: true }), outcome('ciblex', 'known')], now))
      .toEqual({ carrier: 'dpd', choices: [] });
    expect(settleRecognition([outcome('gls-ch', 'known'), outcome('gls-de', 'known')], now))
      .toEqual({ carrier: 'gls-de', choices: [] });
    // GLS France's own tracker answers only French parcels, with the history and no postcode.
    expect(settleRecognition([outcome('gls-ch', 'known'), outcome('gls-de', 'known'), outcome('gls-fr', 'known')], now))
      .toEqual({ carrier: 'gls-fr', choices: [] });
    // GLS's group service answers every network's parcels: the caller's country names the network.
    expect(settleRecognition([outcome('gls-pl', 'known', { countryMatch: 'home' }), outcome('gls-de', 'known'), outcome('gls-ch', 'known')], now))
      .toEqual({ carrier: 'gls-pl', choices: [] });
    expect(settleRecognition([outcome('gls-at', 'known'), outcome('gls-de', 'known')], now))
      .toEqual({ carrier: 'gls-de', choices: [] });
    expect(settleRecognition([outcome('dpd', 'known'), outcome('hermes-de', 'known')], now))
      .toEqual({ choices: ['dpd', 'hermes-de'] });
    expect(settleRecognition([outcome('seur', 'known'), outcome('brt', 'known')], now))
      .toEqual({ choices: ['seur', 'brt'] });
  });

  it('files a number under the carrier that follows it for its delivery carrier', () => {
    // AliExpress shows the buyer the delivery carrier's number; both know it once the parcel has crossed the border.
    expect(settleRecognition([outcome('poste-italiane', 'known'), outcome('aliexpress', 'known')], now))
      .toEqual({ carrier: 'aliexpress', choices: [] });
    expect(settleRecognition([outcome('poste-italiane', 'known', { preferred: true }), outcome('aliexpress', 'known')], now))
      .toEqual({ carrier: 'aliexpress', choices: [] });
    expect(settleRecognition([outcome('poste-italiane', 'known'), outcome('aliexpress', 'unknown')], now))
      .toEqual({ carrier: 'poste-italiane', choices: [] });
    // Sengi Express carries the parcel to Italy under the SDA waybill Poste Italiane delivers it with.
    expect(settleRecognition([outcome('poste-italiane', 'known'), outcome('sengi-express', 'known')], now))
      .toEqual({ carrier: 'sengi-express', choices: [] });
    // An old AliExpress parcel that used the number says nothing about this one.
    expect(settleRecognition([outcome('poste-italiane', 'known', { lastActivityAt: '2026-09-09T00:00:00Z' }),
      outcome('aliexpress', 'known', { lastActivityAt: '2026-01-02T00:00:00Z' })], now))
      .toEqual({ carrier: 'poste-italiane', choices: [] });
  });

  it('settles one brand\'s networks on the one serving the caller\'s country, after any that needs no input', () => {
    const postcode = { needsInput: 'postcode' } as const;
    expect(settleRecognition([outcome('gls-ch', 'known', { ...postcode, countryMatch: 'home' }), outcome('gls-de', 'known', postcode)], now))
      .toEqual({ carrier: 'gls-ch', choices: [] });
    expect(settleRecognition([outcome('gls-ch', 'known', { ...postcode, countryMatch: 'served' }), outcome('gls-de', 'known', postcode)], now))
      .toEqual({ carrier: 'gls-ch', choices: [] });
    expect(settleRecognition([outcome('gls-ch', 'known', postcode), outcome('gls-de', 'known', { ...postcode, countryMatch: 'home' })], now))
      .toEqual({ carrier: 'gls-de', choices: [] });
    expect(settleRecognition([outcome('dpd', 'known'), outcome('dpd-de', 'known', { countryMatch: 'home' })], now))
      .toEqual({ carrier: 'dpd-de', choices: [] });
    // GLS France knowing the number makes it a French parcel, tracked without a postcode.
    expect(settleRecognition([
      outcome('gls-ch', 'known', { ...postcode, countryMatch: 'home' }), outcome('gls-de', 'known', postcode), outcome('gls-fr', 'known'),
    ], now)).toEqual({ carrier: 'gls-fr', choices: [] });
    // Number evidence still comes first, and unrelated carriers stay a choice.
    expect(settleRecognition([outcome('dpd', 'known', { countryMatch: 'home' }), outcome('dpd-de', 'known', { preferred: true })], now))
      .toEqual({ carrier: 'dpd-de', choices: [] });
    expect(settleRecognition([outcome('dpd', 'known', { countryMatch: 'home' }), outcome('hermes-de', 'known')], now))
      .toEqual({ choices: ['dpd', 'hermes-de'] });
  });

  it('carries the caller\'s country from the candidates to the settled network', async () => {
    const settled = async (countryHint?: string) => settleRecognition(await recognizeAll(
      recognitionCandidates('12345678901', { countryHint }),
      async (carrier) => ({ known: carrier === 'gls-ch' || carrier === 'gls-de' }),
      1_000,
    ), now).carrier;
    expect(await settled('CH')).toBe('gls-ch');
    expect(await settled('LI')).toBe('gls-ch');
    expect(await settled('DE')).toBe('gls-de');
    expect(await settled()).toBe('gls-de');
    expect(await settled('FR')).toBe('gls-de');
  });
});

describe('Ozon unseparated postings', () => {
  it.each(['4827163500481', '014827163501281'])('offers %s without claiming ownership and asks Ozon first only in its markets', number => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(number).candidates).toContain('ozon-logistics');
    for (const phase of ['http', 'browser'] as const) {
      for (const countryHint of ['RU', 'BY', 'KZ']) {
        expect(recognitionAskedCarriers(number, { phase, countryHint })[0]).toBe('ozon-logistics');
      }
      // Elsewhere, even named by a hint, it comes after every other candidate.
      for (const countryHint of [undefined, 'GB', 'US', 'XX']) {
        expect(outsideCountryLast(number, 'ozon-logistics', { phase, countryHint, hint: 'ozon-logistics' }), countryHint).toBe(true);
      }
    }
  });

  it('asks Ozon only about a posting index that begins with a zero', () => {
    // A posting's index within its order is four digits from 0001: 2048 is no posting's.
    for (const number of ['4827163520481', '014827163520481']) {
      expect(detectCarrierMatch(number).candidates).toContain('ozon-logistics');
      for (const phase of ['http', 'browser'] as const) {
        for (const countryHint of [undefined, 'RU', 'ES']) {
          expect(recognitionAskedCarriers(number, { phase, countryHint }), `${phase} ${countryHint}`).not.toContain('ozon-logistics');
        }
      }
    }
  });

  it('keeps printed posting ownership and Rocket references separate', () => {
    expect(detectCarrierMatch('48271635-2048-1')).toMatchObject({ carrier: 'ozon-logistics', confidence: 'high' });
    for (const number of ['482716352048', '48271635204811']) {
      expect(detectCarrierMatch(number).candidates).not.toContain('ozon-logistics');
    }
    expect(recognitionAskedCarriers('PL-123456-shop', { countryHint: 'RU' })).not.toContain('ozon-logistics');
  });
});
