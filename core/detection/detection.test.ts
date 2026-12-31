import { describe, expect, it } from 'vitest';
import { DETECTION_RULE_IDS } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { recognitionAskedCarriers } from '../catalog/recognition.js';
import { checksumFailures } from './detect.js';
import {
  checksumRejections,
  detectCarrier,
  detectCarrierMatch,
  followsTaxLabel,
  formatTrackingNumber,
  isValidDpdParcelNumber,
  isValidGlsParcelNumber,
  isValidHermesParcelNumber,
  isValidMondialRelayBarcode,
  isValidS10TrackingNumber,
  keywordNumberInText,
  keywordNumberMatchInText,
  normalizeTrackingNumber,
  parseTrackingInput,
  recognizedNumberInText,
  supportsSwissPostHandoff,
  validTrackingNumber,
} from './index.js';

/**
 * The per-carrier number expectations live in src/lib/carriers.test.ts until
 * the corpus sweep replaces them. What this file pins down is the engine
 * itself, and in particular the one behaviour that had two implementations
 * before the move: the server copy of the S10 check skipped normalization.
 */
describe('S10, with one implementation for the client and the server', () => {
  it('agrees with the former server implementation on already-normalized input', () => {
    expect(isValidS10TrackingNumber('RA999999987CH')).toBe(true);
    expect(isValidS10TrackingNumber('RA999999989CH')).toBe(false);
    expect(isValidS10TrackingNumber('RA99999998CH')).toBe(false);
    expect(supportsSwissPostHandoff('LW230226618CH')).toBe(true);
    expect(supportsSwissPostHandoff('LW230226619CH')).toBe(false);
    expect(supportsSwissPostHandoff('RR230226618CH')).toBe(false);
  });

  it('now also accepts the printed spelling the server copy used to reject', () => {
    expect(isValidS10TrackingNumber('ra 999.999-987 ch')).toBe(true);
    expect(supportsSwissPostHandoff('lw 230 226 618 ch')).toBe(true);
  });
});

describe('Chronopost numbers with an S10 check digit', () => {
  it.each(['XR999999987TS', 'XT999999987TS', 'XT999999987FR', 'XR999999987DE'])('selects Chronopost for %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'chronopost', confidence: 'high', candidates: ['chronopost'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('keeps a mistyped number a Chronopost suggestion rather than international mail', () => {
    expect(detectCarrierMatch('XT999999989TS')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'] });
    expect(recognitionAskedCarriers('XT999999989TS')).toEqual(['chronopost']);
  });

  it.each(['RR999999987TS', 'RR999999987JF', 'RR999999987JB', 'NP999999980JB', 'HL123456789JF'])(
    'selects Chronopost for %s, whose suffix is its own rather than a country',
    (number) => {
      expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'chronopost', confidence: 'high', candidates: ['chronopost'] });
      expect(recognitionAskedCarriers(number)).toEqual([]);
      expect(checksumRejections(number)).toEqual([]);
    },
  );

  it.each(['RR999999987RV', 'RR999999987VF'])('asks Chronopost about %s, a rarer suffix of its own', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['chronopost'] });
    expect(recognitionAskedCarriers(number)).toEqual(['chronopost']);
    expect(checksumRejections(number)).toEqual([]);
  });
});

describe('Taiwanese S10 items', () => {
  it.each(['CP123456785TW', 'EE123456785TW', 'FT123456785TW', 'FZ123456785TW', 'LX123456785TW', 'RR123456785TW', 'UC123456785TW'])('names Chunghwa Post, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'chunghwa-post', confidence: 'high', candidates: ['chunghwa-post'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves other letter post, which its tracker does not follow online, to international mail', () => {
    for (const number of ['UA123456785TW', 'UH123456785TW', 'UX123456785TW']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    }
    expect(detectCarrierMatch('UH123456785CN').candidates).not.toContain('chunghwa-post');
    expect(detectCarrierMatch('UC123456785CN').candidates).not.toContain('chunghwa-post');
  });

  it('names nobody for a failed check digit', () => {
    expect(detectCarrierMatch('LX123456780TW').candidates).not.toContain('chunghwa-post');
  });
});

describe('Australian S10 items', () => {
  it.each(['CF123456785AU', 'EY123456785AU', 'LH123456785AU'])('names Australia Post, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'australia-post', confidence: 'high', candidates: ['australia-post'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves registered and letter-post items to international mail, asking Australia Post first in the browser phase', () => {
    for (const number of ['RR123456785AU', 'UH123456785AU']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
      expect(recognitionAskedCarriers(number), number).not.toContain('australia-post');
      expect(recognitionAskedCarriers(number, { phase: 'browser' })[0], number).toBe('australia-post');
    }
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('EY123456780AU').candidates).not.toContain('australia-post');
    expect(detectCarrierMatch('EY123456785NZ').candidates).not.toContain('australia-post');
  });
});

describe('Slovak S10 items', () => {
  it.each(['CP123456785SK', 'EE123456785SK', 'LK123456785SK', 'RR123456785SK'])('names Slovenská pošta, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'slovenska-posta', confidence: 'high', candidates: ['slovenska-posta'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it about them', () => {
    expect(detectCarrierMatch('UH123456785SK')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('UH123456785SK')[0]).toBe('slovenska-posta');
  });

  it('names nobody for a failed check digit', () => {
    expect(detectCarrierMatch('LK123456780SK').candidates).not.toContain('slovenska-posta');
  });
});

describe('Croatian S10 items', () => {
  it.each(['CP123456785HR', 'EE123456785HR', 'LW123456785HR', 'RR123456785HR'])('names Hrvatska pošta, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'hrvatska-posta', confidence: 'high', candidates: ['hrvatska-posta'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it about them', () => {
    for (const number of ['UH123456785HR', 'VV123456785HR']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
      expect(recognitionAskedCarriers(number)[0], number).toBe('hrvatska-posta');
    }
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('CP123456780HR').candidates).not.toContain('hrvatska-posta');
    expect(detectCarrierMatch('CP123456785HU').candidates).not.toContain('hrvatska-posta');
  });
});

describe('UAE S10 items', () => {
  it.each(['CP123456785AE', 'EE123456785AE', 'LW123456785AE', 'RR123456785AE'])('names Emirates Post, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'emirates-post', confidence: 'high', candidates: ['emirates-post'] });
  });

  it('leaves its other items to international mail', () => {
    expect(detectCarrierMatch('UA123456785AE')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('CP123456780AE').candidates).not.toContain('emirates-post');
    expect(detectCarrierMatch('CP123456785AT').candidates).not.toContain('emirates-post');
  });
});

describe('Polish S10 items', () => {
  it.each(['CP123456785PL', 'EE123456785PL', 'LX123456785PL', 'RR123456785PL'])('names Poczta Polska, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'poczta-polska', confidence: 'high', candidates: ['poczta-polska'] });
  });

  it.each(['VV123456785PL', 'CV123456785PL'])('leaves %s to international mail', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('LX123456784PL').candidates).not.toContain('poczta-polska');
    expect(detectCarrierMatch('LX123456785CZ').candidates).not.toContain('poczta-polska');
  });
});

describe('Estonian S10 items', () => {
  it.each(['CC123456785EE', 'EE123456785EE', 'LL123456785EE', 'RC123456785EE'])('names Omniva, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'omniva', confidence: 'high', candidates: ['omniva'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  // Meest gives these series for parcels to Ukraine, and Omniva's tracker has answered none of them.
  it.each(['RO123456785EE', 'CR123456785EE', 'CV123456785EE', 'UA123456785EE'])('leaves %s to international mail and asks Omniva about it', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers(number)[0]).toBe('omniva');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('RC123456784EE').candidates).not.toContain('omniva');
    expect(detectCarrierMatch('RC123456785LT').candidates).not.toContain('omniva');
  });
});

describe('Slovenian S10 items', () => {
  it.each(['CA123456785SI', 'EE123456785SI', 'LZ123456785SI', 'RA123456785SI'])('names Pošta Slovenije, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'posta-slovenije', confidence: 'high', candidates: ['posta-slovenije'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it about them', () => {
    expect(detectCarrierMatch('UA123456785SI')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('UA123456785SI')[0]).toBe('posta-slovenije');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('RA123456784SI').candidates).not.toContain('posta-slovenije');
    expect(detectCarrierMatch('RA123456785SK').candidates).not.toContain('posta-slovenije');
  });
});

describe('Serbian S10 items', () => {
  it.each(['CE123456785RS', 'ED123456785RS', 'LX123456785RS', 'RR123456785RS'])('names Pošta Srbije, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'posta-srbije', confidence: 'high', candidates: ['posta-srbije'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it.each(['PE123456785RS', 'PM123456785RS', 'PX123456785RS'])('names Pošta Srbije for its parcel %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'posta-srbije', confidence: 'high', candidates: ['posta-srbije'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  // M-ONE gives its parcels PL numbers with the same code.
  it.each(['PL123456785RS', 'PA123456785RS', 'UA123456785RS'])('leaves %s to international mail and asks Pošta Srbije first, then M-ONE', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers(number)[0]).toBe('posta-srbije');
    expect(recognitionAskedCarriers(number)).toContain('m-one');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('RR123456784RS').candidates).not.toContain('posta-srbije');
    expect(detectCarrierMatch('PX123456784RS').candidates).not.toContain('posta-srbije');
    expect(detectCarrierMatch('RR123456785RU').candidates).not.toContain('posta-srbije');
  });
});

describe('Bosnian S10 items', () => {
  // BH Pošta, Pošte Srpske and HP Mostar share the code, so it names nobody, but recognition asks BH Pošta.
  it('leaves them to international mail and asks BH Pošta', () => {
    expect(detectCarrierMatch('RR123456785BA')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('RR123456785BA')).toContain('bh-posta');
    expect(recognitionAskedCarriers('RR123456784BA')).not.toContain('bh-posta');
  });
});

describe('Ukrainian S10 items', () => {
  it.each(['CR123456785UA', 'EE123456785UA', 'LZ123456785UA', 'RB123456785UA'])('names Ukrposhta, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'ukrposhta', confidence: 'high', candidates: ['ukrposhta'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it first', () => {
    expect(detectCarrierMatch('UA123456785UA')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('UA123456785UA')[0]).toBe('ukrposhta');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('CR123456784UA').candidates).not.toContain('ukrposhta');
    expect(detectCarrierMatch('CR123456785RU').candidates).not.toContain('ukrposhta');
  });
});

describe('Russian S10 items', () => {
  it.each(['RA123456785RU', 'LS200000010RU', 'EA300000026RU', 'CR400000032RU'])('names Russian Post, which tracks %s abroad', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'russian-post', confidence: 'high', candidates: ['russian-post'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail', () => {
    expect(detectCarrierMatch('UA500000049RU')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
  });

  it('names nobody for a failed check digit', () => {
    expect(detectCarrierMatch('RA123456784RU').candidates ?? []).not.toContain('russian-post');
  });
});

describe('Kazakh S10 items', () => {
  it.each(['AO123456785KZ', 'CP999999995KZ', 'EL999999995KZ', 'GH999999995KZ', 'LA999999995KZ', 'PD123456785KZ', 'RR999999995KZ', 'UU999999995KZ'])('names Kazpost, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'kazpost', confidence: 'high', candidates: ['kazpost'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail', () => {
    expect(detectCarrierMatch('VV999999995KZ')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
  });

  it('names nobody for a failed check digit', () => {
    expect(detectCarrierMatch('UU999999994KZ').candidates ?? []).not.toContain('kazpost');
  });
});

describe('Italian S10 items', () => {
  it.each(['CE999999987IT', 'CP123456785IT', 'EE999999987IT', 'LC999999987IT', 'RN999999987IT'])('names Poste Italiane, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'poste-italiane', confidence: 'high', candidates: ['poste-italiane'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it about them', () => {
    for (const number of ['KK999999987IT', 'UB999999987IT']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
      expect(recognitionAskedCarriers(number)[0], number).toBe('poste-italiane');
    }
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('CP123456780IT').candidates).not.toContain('poste-italiane');
    expect(detectCarrierMatch('CP123456785IL').candidates).not.toContain('poste-italiane');
  });
});

describe('Greek S10 items', () => {
  it.each(['CP123456785GR', 'EE123456785GR', 'LL123456785GR', 'PW123456785GR', 'RE123456785GR', 'YI123456785GR'])('names ELTA, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'elta', confidence: 'high', candidates: ['elta'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its unregistered items to international mail and asks it about them', () => {
    expect(detectCarrierMatch('UC123456785GR')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('UC123456785GR')[0]).toBe('elta');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('CP123456780GR').candidates).not.toContain('elta');
    expect(detectCarrierMatch('CP123456785CY').candidates).not.toContain('elta');
  });
});

describe('S10 items of posts whose trackers answer their own series', () => {
  // Synthetic numbers: each post's tracked series, then a series left with international mail.
  const posts = [
    ['ptt', 'TR', ['CP', 'EM', 'LX', 'RR']],
    ['ceska-posta', 'CZ', ['CS', 'EE', 'LA', 'RR']],
    ['bulgarian-posts', 'BG', ['CP', 'EE', 'LY', 'RI']],
    ['cyprus-post', 'CY', ['CP', 'EC', 'LA', 'RQ']],
    ['correo-argentino', 'AR', ['CP', 'EE', 'HC', 'LX', 'MC', 'RR', 'SP']],
    ['posta-romana', 'RO', ['CO', 'EE', 'LY', 'RN']],
    ['haypost', 'AM', ['CC', 'EE', 'LF', 'RR']],
  ] as const;

  it.each(posts)('names %s for its own series', (carrier, country, series) => {
    for (const prefix of series) {
      const number = `${prefix}123456785${country}`;
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier, confidence: 'high', candidates: [carrier] });
      expect(recognitionAskedCarriers(number), number).toEqual([]);
    }
  });

  it.each(posts)('leaves other %s items to international mail and asks it about them', (carrier, country) => {
    const number = `UA123456785${country}`;
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers(number)[0]).toBe(carrier);
  });

  it.each(posts)('does not name %s for a failed check digit', (carrier, country) => {
    expect(detectCarrierMatch(`CP123456780${country}`).candidates ?? []).not.toContain(carrier);
  });
});

describe('Latvian S10 items', () => {
  it.each(['CC123456785LV', 'EE123456785LV', 'LY123456785LV', 'RR123456785LV'])('names Latvijas Pasts, which tracks %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'latvijas-pasts', confidence: 'high', candidates: ['latvijas-pasts'] });
    expect(recognitionAskedCarriers(number)).toEqual([]);
  });

  it('leaves its other items to international mail and asks it about them', () => {
    expect(detectCarrierMatch('UH123456785LV')).toMatchObject({ carrier: 'intl-post', confidence: 'high', candidates: ['intl-post'] });
    expect(recognitionAskedCarriers('UH123456785LV')[0]).toBe('latvijas-pasts');
  });

  it('names nobody for a failed check digit or another issuer', () => {
    expect(detectCarrierMatch('RR123456780LV').candidates).not.toContain('latvijas-pasts');
    expect(detectCarrierMatch('RR123456785LT').candidates).not.toContain('latvijas-pasts');
  });
});

describe('Deutsche Post Frankier-IDs', () => {
  it.each(['A0999999986ABCDEF01F', 'A000000000000000000A', 'A4999999986ABCDEF014', 'A5999999986ABCDEF012'])('names DHL, whose letter tracking answers %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'dhl', confidence: 'high', candidates: ['dhl'] });
    expect(detectCarrierMatch(number.toLowerCase())).toMatchObject({ carrier: 'dhl', confidence: 'high' });
  });

  it('names nobody for a failed check character, another order mark or a number without letters', () => {
    for (const number of ['A0999999986ABCDEF010', 'A0999999986ABCDEF01G', 'B0999999986ABCDEF01F', 'A0999999986ABCDEF01', '00123456789012345670',
      // Order marks whose check holds: business mail's, and two the endpoint was not seen to answer.
      '01999999986ABCDEF01B', 'A1999999986ABCDEF019', 'A3999999986ABCDEF015']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('dhl');
    }
    expect(checksumFailures('A0999999986ABCDEF010')).toContainEqual(expect.objectContaining({ carrier: 'dhl', rule: 'dhl-15' }));
  });
});

describe('normalization', () => {
  it('uppercases and strips the separators carriers print', () => {
    expect(normalizeTrackingNumber(' ra 999 999-989 ch ')).toBe('RA999999989CH');
    expect(formatTrackingNumber('993412345699999980')).toBe('99.34.123456.99999980');
  });

  it('reads an SSCC printed behind its bracketed GS1 identifier', () => {
    expect(normalizeTrackingNumber('(00) 3 7012345 678901234 7')).toBe('00370123456789012347');
    expect(validTrackingNumber('(00) 3 7012345 678901234 7')).toBe(true);
    expect(detectCarrierMatch('(00) 3 7012345 678901234 7')).toEqual(detectCarrierMatch('00370123456789012347'));
    expect(parseTrackingInput('(00) 370123456789012347')).toMatchObject({ source: 'number', candidates: detectCarrierMatch('00370123456789012347').candidates });
  });

  it('reads an Australia Post label barcode as the article ID it carries', () => {
    // The barcode and article ID of Australia Post's label metadata example:
    // https://developers.auspost.com.au/content/apis/shipping-and-tracking/info/api-resources/generate-label-metadata.html
    const barcode = '0199312650999998912JD020603601000931508';
    expect(normalizeTrackingNumber(barcode)).toBe('2JD020603601000931508');
    expect(normalizeTrackingNumber('01 99312650999998 91 2JD020603601000931508')).toBe('2JD020603601000931508');
    expect(detectCarrierMatch(barcode)).toEqual(detectCarrierMatch('2JD020603601000931508'));
    expect(detectCarrierMatch(barcode)).toMatchObject({ carrier: 'australia-post', confidence: 'high' });
    // A GTIN or an article ID whose check digit fails leaves the barcode as typed.
    for (const raw of ['0199312650999997912JD020603601000931508', '0199312650999998912JD020603601000931507']) {
      expect(normalizeTrackingNumber(raw)).toBe(raw);
    }
  });

  it('reads a Colissimo label barcode as the parcel number it carries', () => {
    // The barcode and the parcel number of Colissimo's label note:
    // https://www.colissimo.entreprise.laposte.fr/sites/default/files/2021-03/note-format-GeoLabel-national_2.1_ELA.pdf
    expect(normalizeTrackingNumber('%0010000119V0000148195226250')).toBe('9V00001481952');
    // The label prints the barcode's characters without the %, with a check character after them.
    const printed = '0010000119V0000148195226250W';
    expect(normalizeTrackingNumber(printed)).toBe('9V00001481952');
    expect(normalizeTrackingNumber('0010 000 119V 0000 1481 95 226 250 w')).toBe('9V00001481952');
    expect(detectCarrierMatch(printed)).toEqual(detectCarrierMatch('9V00001481952'));
    expect(detectCarrierMatch(printed)).toMatchObject({ carrier: 'la-poste', confidence: 'high' });
    expect(parseTrackingInput(printed)).toMatchObject({ source: 'number', carrier: 'la-poste' });
    // Another check character, no check character without the %, or no 11 before the parcel number leave it as typed.
    for (const raw of ['0010000119V0000148195226250A', '0010000119V0000148195226250', '0010000129V0000148195226250F']) {
      expect(normalizeTrackingNumber(raw)).toBe(raw);
    }
  });

  it('reads a number whose label prints its last digit in brackets, as PIN AG’s does', () => {
    expect(normalizeTrackingNumber('100000000000(1)')).toBe('1000000000001');
    expect(normalizeTrackingNumber('0100 1234 5678 901(2)')).toBe('0100123456789012');
    expect(parseTrackingInput('010012345678901(2)')).toMatchObject({ source: 'number', preferred: ['pin-ag'],
      candidates: detectCarrierMatch('0100123456789012').candidates });
    // A digit run too short for a parcel number, or a bracketed group of more than one digit, stays as typed.
    for (const raw of ['12345678901(2)', '123456789012(34)']) expect(validTrackingNumber(raw)).toBe(false);
  });

  it('reads a letter O typed in an S10 serial as the zero its check digit asks for', () => {
    expect(normalizeTrackingNumber('cio 0000000 5nl')).toBe('CI000000005NL');
    expect(detectCarrierMatch('CIO00000005NL')).toEqual(detectCarrierMatch('CI000000005NL'));
    expect(detectCarrierMatch('CIO00000005NL').confidence).not.toBe('none');
    // A serial whose check digit fails either way stays as typed.
    expect(normalizeTrackingNumber('CIO00000001NL')).toBe('CIO00000001NL');
    // Egypt Post's own ENO, eight digits and EG holds the letter, whatever the digits' check says.
    expect(normalizeTrackingNumber('ENO00000005EG')).toBe('ENO00000005EG');
    expect(detectCarrierMatch('ENO00000005EG').candidates).toContain('egypt-post');
    expect(normalizeTrackingNumber('EEO00000005EG')).toBe('EE000000005EG');
  });

  it('reads a 1 or a 0 typed for a Juxi Express line’s second letter as the letter I or O', () => {
    expect(normalizeTrackingNumber('jxcy1 0000000001 yq')).toBe('JXCYI0000000001YQ');
    expect(normalizeTrackingNumber('JXCZ00000000001YQ')).toBe('JXCZO0000000001YQ');
    expect(detectCarrierMatch('JXCY10000000001YQ')).toEqual(detectCarrierMatch('JXCYI0000000001YQ'));
    expect(detectCarrierMatch('JXCY10000000001YQ').candidates).toContain('juxi-express');
    // Another digit, another length or another code stays as typed.
    for (const typed of ['JXCY20000000001YQ', 'JXCY1000000001YQ', 'JXDY10000000001YQ', 'JXCY10000000001YT']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a zero typed for a HuaHan line’s second letter as the letter O', () => {
    expect(normalizeTrackingNumber('hhwn0 9999999980 yq')).toBe('HHWNO9999999980YQ');
    expect(detectCarrierMatch('HHWN09999999980YQ')).toEqual(detectCarrierMatch('HHWNO9999999980YQ'));
    expect(detectCarrierMatch('HHWN09999999980YQ')).toMatchObject({ carrier: 'huahan', confidence: 'high' });
    // Another digit, another length or another code stays as typed.
    for (const typed of ['HHWN19999999980YQ', 'HHWN0999999998YQ', 'HHXN09999999980YQ', 'HHWN09999999980YT']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a J&T Express Germany waybill with a zero of its run typed twice with one zero fewer', () => {
    expect(normalizeTrackingNumber('jtde 1000 0073 1298 5')).toBe('JTDE100007312985');
    expect(normalizeTrackingNumber('JTDE9000000979616')).toBe('JTDE900000979616');
    expect(detectCarrierMatch('JTDE1000007312985')).toEqual(detectCarrierMatch('JTDE100007312985'));
    expect(detectCarrierMatch('JTDE1000007312985')).toMatchObject({ carrier: 'j-and-t-de', confidence: 'high' });
    // One zero fewer failing the check digit, or no third zero after the first two digits, stays as typed.
    for (const typed of ['JTDE1000007312984', 'JTDE1200107312985', 'JTDE0123456789012', 'JTDE1000073129855']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a Packlink reference with a zero of its leading run typed twice with one zero fewer', () => {
    expect(normalizeTrackingNumber('es2026pro 00003 999999')).toBe('ES2026PRO0003999999');
    expect(normalizeTrackingNumber('DE2019PRO00000999999')).toBe('DE2019PRO0000999999');
    expect(detectCarrierMatch('ES2026COM00000999999')).toMatchObject({ carrier: 'packlink', confidence: 'high' });
    // Eleven digits opening with fewer than four zeros, or ten or twelve digits, stay as typed.
    for (const typed of ['ES2026PRO00039999999', 'ES2026PRO0003999999', 'ES2026PRO000009999999', 'ES1926PRO00000999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O in a UPS number as the zero its check digit asks for', () => {
    expect(normalizeTrackingNumber('1z 9o9 999 01 2345 678 5')).toBe('1Z9099990123456785');
    expect(normalizeTrackingNumber('1Z999AA1O123456784')).toBe('1Z999AA10123456784');
    expect(detectCarrierMatch('1Z9O99990123456785')).toEqual(detectCarrierMatch('1Z9099990123456785'));
    expect(detectCarrierMatch('1Z9O99990123456785')).toMatchObject({ carrier: 'ups', confidence: 'high' });
    // A number whose check digit holds as typed, or fails with the zero too, stays as typed; so does another letter.
    for (const typed of ['1Z999AA10123456784', '1Z9O99990199999993', '1Z9O99990123456786', '1Z9I99990123456785', '1Z9O9999012345678']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O in an Evri barcode\'s digits as the zero its check digit asks for', () => {
    expect(normalizeTrackingNumber('ho0rva0538924343')).toBe('H00RVA0538924343');
    expect(detectCarrierMatch('HO0RVA0538924343')).toEqual(detectCarrierMatch('H00RVA0538924343'));
    expect(normalizeTrackingNumber('HOO RVA 0538924343')).toBe('H00RVA0538924343');
    expect(normalizeTrackingNumber('H0ORVA0538924343')).toBe('H00RVA0538924343');
    // A barcode whose check digit holds as typed, or fails with the zero too, stays as typed; so does an O among its letters.
    for (const typed of ['H00RVA0538924343', 'HO0RVA0538924344', 'HOORVA0538924344', 'H00RVA053892434O', 'H00ROA0538924343']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a 1 typed for the letter I of an Evri barcode\'s service code IAA when its check digit asks for it', () => {
    expect(normalizeTrackingNumber('h001 aa28 3788 5851')).toBe('H00IAA2837885851');
    expect(detectCarrierMatch('H001AA2837885851')).toEqual(detectCarrierMatch('H00IAA2837885851'));
    // A barcode whose check digit holds as typed, or fails with the letter too, stays as typed; so does a 1 in another service's code.
    for (const typed of ['H001AA2837885852', 'H001AA2837885858', 'H001HA2837885851', 'H001AA283788585']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a zero typed for an S10 number’s second letter as the letter O its check digit asks for', () => {
    expect(normalizeTrackingNumber('r0 000 000 005 at')).toBe('RO000000005AT');
    expect(detectCarrierMatch('R0000000005AT')).toEqual(detectCarrierMatch('RO000000005AT'));
    expect(detectCarrierMatch('R0000000005AT')).toMatchObject({ carrier: 'austrian-post', confidence: 'high' });
    // Nine digits whose check digit fails, or another zero, stay as typed.
    for (const typed of ['R0000000001AT', 'R1000000005AT', '00000000005AT', 'P0101000000DA']) expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    expect(detectCarrierMatch('P0101000000DA').candidates).toContain('flash-express-ph');
  });

  it('reads a letter O typed after JD as the zero of a DHL Express piece', () => {
    for (const typed of ['jdo 146 12345678901234', 'JJDO14612345678901234', 'JDO14612345678901234J']) {
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'dhl-express', confidence: 'high' });
    }
    expect(normalizeTrackingNumber('jdo 146 12345678901234')).toBe('JD014612345678901234');
    // Only the piece's own length and range: anything else stays as typed.
    for (const typed of ['JDO24612345678901234', 'JDO1461234567890123', 'JDOA4612345678901234']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('restores the (J) of a DHL licence plate of JD, 000030 and eighteen digits', () => {
    for (const typed of ['JD000030999999999999999999', 'jd 000030 999999 999999 999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('JJD000030999999999999999999');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'dhl', confidence: 'high' });
    }
    // Another length or range stays as typed.
    for (const typed of ['JD00003099999999999999999', 'JD0000309999999999999999999', 'JD000031999999999999999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O typed after JRT as a stray letter in a JRT number', () => {
    for (const typed of ['jrto 0000000001 mm', 'JRTO0000000001MM']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('JRT0000000001MM');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'jrt', confidence: 'high' });
    }
    // A letter O among the ten digits is a zero typed as a letter.
    for (const typed of ['JRTOO00000001MM', 'JRTO000000001MM', 'jrt 00o0000001 mm']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('JRT0000000001MM');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'jrt', confidence: 'high' });
    }
    // Only JRT's own length and suffix: anything else stays as typed.
    for (const typed of ['JRTO00000000001MM', 'JRTO0000000001AB', 'JRTOO0000000001MM', 'JRTOO000000001AB']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among the digits of a Speedaf number as a zero', () => {
    for (const [typed, waybill, confidence] of [
      ['NGO20099999999', 'NG020099999999', 'low'], ['ng o200 9999 999o', 'NG020099999990', 'low'],
      ['GHO20099999999T', 'GH020099999999T', 'high'], ['MAO99999999R', 'MA099999999R', 'high'], ['AOO99999999E', 'AO099999999E', 'high'],
    ] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toEqual(detectCarrierMatch(waybill));
      expect(detectCarrierMatch(typed), typed).toMatchObject({ confidence });
      expect(detectCarrierMatch(typed).candidates, typed).toContain('speedaf');
    }
    // A country Speedaf has no numbers for, another length or another last letter stays as typed.
    for (const typed of ['FRO20099999999', 'FRO99999999R', 'NGO2009999999', 'NGO200999999999', 'MAO99999999', 'MAO99999999T', 'MAO99999999C']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O typed after GFUS or GFCA as the zero of a GOFO waybill', () => {
    for (const [typed, waybill, carrier] of [
      ['gfcao 1357924680135', 'GFCA01357924680135', 'gofo-ca'],
      ['GFUSO1357924680135', 'GFUS01357924680135', 'gofo'],
    ] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier, confidence: 'high' });
    }
    // Only right after the region, at the waybill's own length: anything else stays as typed.
    for (const typed of ['GFCAO135792468013', 'GFCAO13579246801351', 'GFCAOO357924680135', 'GFCA0O357924680135', 'GFUKO1357924680135']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O typed after the C of an Evri UK C00HHA barcode as a zero', () => {
    for (const typed of ['cooHHA9999990001', 'CO0 HHA 9999990001', 'C0OHHA9999990001']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('C00HHA9999990001');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'unknown', candidates: ['evri-uk'] });
    }
    // Only before HHA, at the barcode's own length: anything else stays as typed.
    for (const typed of ['COOHHB9999990001', 'COOHHA999999000', 'COOHHA99999900011', 'DOOHHA9999990001']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O typed after CAA as the zero of a JiaYou reference', () => {
    for (const [typed, reference] of [['jy99caaod999990001', 'JY99CAA0D999990001'], ['GV99 CAAO U999 990001', 'GV99CAA0U999990001']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(reference);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'jiayou', confidence: 'high' });
    }
    // Only JY or GV, right after CAA, at the reference's own length: anything else stays as typed.
    for (const typed of ['JY99CAAOD99999000', 'JY99CAAOD9999900011', 'JY99CAAO9999990001', 'AB99CAAOD999990001', 'JY99USAOD999990001']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O in an Allegro One AD0 number as a zero', () => {
    for (const typed of ['ado jdfz5hczx7sb3g', 'ADOJDFZ5HCZX7SB3G', 'AD0JDFZ5HCZX7SBOG', 'ADOJDFZ5HCZXOSB3G']) {
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'allegro-one', confidence: 'high' });
    }
    expect(normalizeTrackingNumber('ADOJDFZ5HCZX7SB3G')).toBe('AD0JDFZ5HCZX7SB3G');
    // Only at Allegro One's length and with its letters, which hold no other vowel: anything else stays as typed.
    for (const typed of ['ADOJDFZ5HCZX7SB3', 'ADOJDFZ5HCZX7SB3GG', 'ADOJAFZ5HCZX7SB3G', 'ACOJDFZ5HCZX7SB3G']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a number pasted twice in a row once', () => {
    expect(normalizeTrackingNumber('FR5820461937 FR5820461937')).toBe('FR5820461937');
    expect(detectCarrierMatch('FR5820461937FR5820461937')).toMatchObject({ carrier: 'amazon-logistics', confidence: 'high' });
    expect(normalizeTrackingNumber('RR123456785CNRR123456785CN')).toBe('RR123456785CN');
    // Synthetic numbers. Eleven digits pasted twice fit Australia Post's 22-digit shape: only a GS1 check digit that holds keeps them whole.
    expect(normalizeTrackingNumber('03141592653 03141592653')).toBe('03141592653');
    expect(normalizeTrackingNumber('0123456789001234567890')).toBe('0123456789001234567890');
    // Two different numbers, or a repeat shorter than ten characters, stay as typed.
    for (const typed of ['FR5820461937FR4820461937', '123456789123456789', 'ABCABC', '0'.repeat(26)]) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a number pasted into itself once', () => {
    // Synthetic numbers: a paste with the cursor before JP, after the R, and before the last digit.
    expect(normalizeTrackingNumber('EN123456785EN123456785JPJP')).toBe('EN123456785JP');
    expect(detectCarrierMatch('EN123456785EN123456785JPJP')).toMatchObject({ carrier: 'japan-post' });
    expect(normalizeTrackingNumber('en123456785 en123456785jp jp')).toBe('EN123456785JP');
    expect(normalizeTrackingNumber('RRR123456785CNR123456785CN')).toBe('RR123456785CN');
    // Halves that differ by one character, a check digit that fails, a shape without one, a block too
    // short to be a number, or one of two characters stay as typed.
    for (const typed of ['EN123456785EN123456784JPJP', 'EN123456785EN123456785JPJX', 'EN123456784EN123456784JPJP',
      'FR582046193FR58204619377', 'ABCABCAB', 'EN1234EN1234JPJP', `ZZ${'0'.repeat(40)}`]) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among a JS Express waybill\'s digits as a zero', () => {
    for (const typed of ['jseab 000000001o yq', 'JSEAB000000001OYQ', 'JSEABO00000001OYQ']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('JSEAB0000000010YQ');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'js-express', confidence: 'high' });
    }
    // Only between JSE's letters and YQ, at its own length: anything else stays as typed.
    for (const typed of ['JSEOB0000000001YQ', 'JSEAB00000001OYQ', 'JSEAB0000000001OYQ', 'JSEAB000000001OAB', 'FEIAB000000001OYQ']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among a WanbExpress waybill\'s digits as a zero', () => {
    for (const typed of ['WNBZZO000000001YQ', 'wnbzz o00000000o yq']) {
      const waybill = typed.startsWith('W') ? 'WNBZZ0000000001YQ' : 'WNBZZ0000000000YQ';
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'wanbexpress', confidence: 'high' });
    }
    // The series letters keep a letter O, and anything off WanbExpress's length stays as typed.
    for (const typed of ['WNBZO0000000001YQ', 'WNBZZO00000001YQ', 'WNBZZO0000000001YQ', 'WNBZZO000000001AB']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among a Meiteshun waybill\'s digits as a zero, and gives one typed without FS its FS back', () => {
    for (const [typed, waybill] of [['AMTSO99999999FS', 'AMTS099999999FS'], ['amts o9999 999o fs', 'AMTS099999990FS'],
      ['AMTS099999999', 'AMTS099999999FS'], ['amts 0999 9999 9', 'AMTS099999999FS'], ['AMTSO99999999', 'AMTS099999999FS']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'mtscn', confidence: 'high' });
    }
    // The prefix keeps its letters, and anything off Meiteshun's length or ending stays as typed.
    for (const typed of ['AMTSO9999999FS', 'AMTSO999999999FS', 'AMTSO99999999FX', 'AMTXO99999999FS', 'AMTS09999999',
      'AMTS0999999999', 'AMTX099999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads MTS, nine digits and FS as a Meiteshun waybill typed without its A', () => {
    for (const [typed, waybill] of [['MTS999999999FS', 'AMTS999999999FS'], ['mts 9999 9999o fs', 'AMTS999999990FS']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'mtscn', confidence: 'high' });
    }
    // Only the A goes back: anything off Meiteshun's length or ending stays as typed.
    for (const typed of ['MTS99999999FS', 'MTS9999999999FS', 'MTS999999999FX', 'MTX999999999FS', 'MTS999999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads AMT, nine digits and FS as a Meiteshun waybill typed without its S', () => {
    for (const [typed, waybill] of [['AMT999999999FS', 'AMTS999999999FS'], ['amt 9999 9999o fs', 'AMTS999999990FS']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'mtscn', confidence: 'high' });
    }
    // Only the S goes back: anything off Meiteshun's length or ending stays as typed.
    for (const typed of ['AMT99999999FS', 'AMT9999999999FS', 'AMT999999999FX', 'AMX999999999FS', 'AMT999999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads ATMS, nine digits and FS as a Meiteshun waybill typed with its M and T swapped', () => {
    for (const [typed, waybill] of [['ATMS999999999FS', 'AMTS999999999FS'], ['atms 9999 9999o fs', 'AMTS999999990FS']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'mtscn', confidence: 'high' });
    }
    // Only the letters swap back: anything off Meiteshun's length or ending stays as typed.
    for (const typed of ['ATMS99999999FS', 'ATMS9999999999FS', 'ATMS999999999FX', 'ATMX999999999FS', 'ATMS999999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among a TopYou waybill\'s digits as a zero, and one O before eight digits as its two zeros', () => {
    for (const [typed, waybill] of [['TYZRBO099999999YQ', 'TYZRB0099999999YQ'], ['tyzrb oo99 9999 99 yq', 'TYZRB0099999999YQ'],
      ['TYZRBO99999999YQ', 'TYZRB0099999999YQ'], ['tyzrb o9999 9999 yq', 'TYZRB0099999999YQ']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'topyou', confidence: 'high' });
    }
    // The prefix keeps its letters, and anything off TopYou's length or ending stays as typed.
    for (const typed of ['TYZRBO9999999YQ', 'TYZRBO9999999999YQ', 'TYZRBO99999999YX', 'TYZSBO99999999YQ', 'TYZR0O99999999YQ',
      'TYZRB0099999999YAB', 'TYZRBOO9999999YQ']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads an I or a V typed for the Y of a TopYou waybill\'s TYZRB as that Y', () => {
    for (const typed of ['TIZRB0099999999YQ', 'tvzrb 0099 9999 99 yq']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('TYZRB0099999999YQ');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'topyou', confidence: 'high' });
    }
    // Another letter, another fifth letter, other opening digits or another length can be another forwarder's.
    for (const typed of ['TXZRB0099999999YQ', 'TIZRC0099999999YQ', 'TIZRB9999999999YQ', 'TVZRB009999999YQ', 'TVZRB00999999999YQ']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it("reads a 4PX number typed without its last N as the whole number when its check digit holds", () => {
    for (const typed of ['4PX3001521662170C', '4px 3001 5216 6217 0c']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('4PX3001521662170CN');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'four-px', confidence: 'high' });
    }
    // Another check digit, letter or length stays as typed.
    for (const typed of ['4PX3001521662171C', '4PX3001521662170N', '4PX3001521662170', '4PX300152166217C', '4PX30015216621700C']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a zero typed after OMG before thirteen digits as the letter O OMGO\'s waybills hold there', () => {
    for (const typed of ['OMG00000000999999', 'omg0 0000 0009 99999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('OMGO0000000999999');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'omgo', confidence: 'high' });
    }
    // Anything off OMGO's length, or another digit after OMG, stays as typed.
    for (const typed of ['OMG0000000099999', 'OMG000000000999999', 'OMGO0000000999999', 'OMG10000000999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a letter O among a YWE waybill\'s fourteen digits as a zero, and a letter J as a one', () => {
    for (const [typed, waybill] of [['YWEOOOO9999999975', 'YWE00009999999975'], ['ywe o000 9999 9999 68', 'YWE00009999999968'],
      ['YWE0000J999999993', 'YWE00001999999993'], ['ywe oooo j999 9999 62', 'YWE00001999999962']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'ywe', confidence: 'high' });
    }
    // The prefix keeps its letters, and anything off YWE's fourteen digits stays as typed.
    for (const typed of ['YWEOOOO999999997', 'YWEOOOO99999999975', 'YWOOOOO9999999975', 'YWEOOOO999999997X', 'YWE0000J99999999', 'YWJ0000199999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads YWE and thirteen digits opening 0001 as a YWE waybill typed with one leading zero fewer when its check digit holds', () => {
    for (const [typed, waybill] of [['YWE0001999999993', 'YWE00001999999993'], ['ywe 0001 2345 6789 5', 'YWE00001234567895']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'ywe', confidence: 'high' });
    }
    // A failing check digit, other leading digits and other lengths stay as typed.
    for (const typed of ['YWE0001999999990', 'YWE0000199999994', 'YWE0002999999990', 'YWE000199999999', 'YWE00019999999993']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a Straightship Canada waybill without a letter S after its check digit', () => {
    // A public sample (carriers/straightship/numbers.json) with the S.
    for (const typed of ['STRCA6096486792700S', 'strca 6096 4867 9270 0 s']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('STRCA6096486792700');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'straightship', confidence: 'high' });
    }
    // A failing check digit, another length or another prefix keeps its S.
    for (const typed of ['STRCA6096486792701S', 'STRCA609648679270S', 'STRCA60964867927000S', 'STRTD6096486792700S']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads QY after five letters and ten digits as the YQ such waybills end with', () => {
    for (const typed of ['JSEAA9999999999QY', 'jseaa 99999 99999 qy']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('JSEAA9999999999YQ');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'js-express', confidence: 'high' });
    }
    // A letter O among the digits is still a zero.
    expect(normalizeTrackingNumber('JSEAA999999999OQY')).toBe('JSEAA9999999990YQ');
    // Another layout keeps its QY.
    for (const typed of ['JSEAA999999999QY', 'JSEAA99999999999QY', 'JSEA9999999999QY', 'JSEAA9999999999QX']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads YO after five letters and ten digits as the YQ such waybills end with', () => {
    for (const typed of ['FARAA9999999999YO', 'faraa 99999 99999 yo']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('FARAA9999999999YQ');
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'far-international', confidence: 'high' });
    }
    expect(normalizeTrackingNumber('JSEAA999999999OYO')).toBe('JSEAA9999999990YQ');
    // Another layout keeps its YO.
    for (const typed of ['FARAA999999999YO', 'FARAA99999999999YO', 'FARA9999999999YO', 'FARAA9999999999OY', 'YOTN20261211999999999']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads another letter after the Y of five letters and ten digits as the Q such waybills end with', () => {
    for (const [typed, number, carrier] of [
      ['TYZRZ0000000017YR', 'TYZRZ0000000017YQ', 'topyou'], ['tyzrz 0000 0000 17 yr', 'TYZRZ0000000017YQ', 'topyou'],
      ['TYZRZOO00000017YR', 'TYZRZ0000000017YQ', 'topyou'], ['JXCAA9999999999YU', 'JXCAA9999999999YQ', 'juxi-express'],
    ] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(number);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier, confidence: 'high' });
    }
    // Forwarders whose waybills end in letters of their own keep them, as does any other layout.
    for (const typed of ['FEIAA9999999999YR', 'UTECP9999999999YR', 'WNBAA9999999999YR', 'YTTGJ9999999999YR', 'ZLXAA9999999999YR',
      'FARAA999999999YR', 'FARAA99999999999YR', 'FARA9999999999YR', 'FARAA9999999999ZQ', 'UL999999999YP']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a zero typed for a JS Express waybill\'s second letter as the letter O', () => {
    for (const [typed, waybill] of [['JSEA00000000001YQ', 'JSEAO0000000001YQ'], ['jsea0 000000001o yq', 'JSEAO0000000010YQ']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(waybill);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'js-express', confidence: 'high' });
    }
    // Only a zero in that place, after one letter and before ten digits: other digits and lengths stay as typed.
    for (const typed of ['JSEA10000000001YQ', 'JSEA0000000001YQ', 'JSEA000000000001YQ', 'JSE000000000001YQ', 'FEIA00000000001YQ']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('drops the slashes of a NO LIMIT shipment number, which reads the same without them', () => {
    for (const typed of ['P/40017/LSMP/2026', ' p/40017/lsmp/2026 ', 'P40017/LSMP/2026', 'P 40017 LSMP 2026']) {
      expect(normalizeTrackingNumber(typed), typed).toBe('P40017LSMP2026');
      expect(validTrackingNumber(typed), typed).toBe(true);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'no-limit', confidence: 'high', candidates: ['no-limit'] });
    }
    expect(parseTrackingInput('Numer przesyłki: P/40017/LSMP/2026, dostawa jutro')).toMatchObject({ source: 'text', trackingNumber: 'P/40017/LSMP/2026', carrier: 'no-limit' });
    // Another layout keeps its slashes, and stays no number.
    for (const typed of ['P/40017/SMP/2026', 'P//LSMP/2026', 'P/40017/LSMP/1999', 'Q/40017/LSMP/2026']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
      expect(validTrackingNumber(typed), typed).toBe(false);
    }
  });

  it('drops the slash MRW prints after the office\'s five digits', () => {
    for (const [typed, number] of [['01234/A567890', '01234A567890'], [' 01234/a567890 ', '01234A567890'], ['01234/5678901', '012345678901']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(number);
      expect(validTrackingNumber(typed), typed).toBe(true);
      expect(detectCarrierMatch(typed).candidates, typed).toContain('mrw');
    }
    expect(detectCarrierMatch('01234/A567890')).toMatchObject({ carrier: 'mrw', confidence: 'high' });
    expect(parseTrackingInput('Nº Etiqueta 01234/A567890, entrega mañana')).toMatchObject({ source: 'text', carrier: 'mrw' });
    // Other splits keep their slash: NACEX's four and eight digits, and no other layout is a number.
    expect(normalizeTrackingNumber('1234/56789012')).toBe('1234/56789012');
    for (const typed of ['0123/4A567890', '012345/A56789', '01234/AA67890', '01234/A5678901']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
      expect(validTrackingNumber(typed), typed).toBe(false);
    }
  });

  it('accepts one underscore inside a number, as Better Trucks writes its BTS_ numbers', () => {
    expect(normalizeTrackingNumber(' bts_0123smpl002 ')).toBe('BTS_0123SMPL002');
    expect(validTrackingNumber(' bts_0123smpl002 ')).toBe(true);
    expect(parseTrackingInput('BTS_0123SMPL002')).toMatchObject({ source: 'number', trackingNumber: 'BTS_0123SMPL002' });
    for (const raw of ['_BTS0123SMPL002', 'BTS0123SMPL002_', 'BTS__0123SMPL002', 'BTS_0123_SMPL002', 'BTS_SMPL']) {
      expect(validTrackingNumber(raw), raw).toBe(false);
    }
  });

  it('leaves other bracketed GS1 identifiers as typed', () => {
    // (420) carries the destination ZIP, which is no parcel number.
    for (const raw of ['(420) 12345', '(420) 12345 (92) 612 90 100 13043 50825 07', '(00) 37012345678901234', '(01) 09501101530003']) {
      expect(normalizeTrackingNumber(raw)).toContain('(');
      expect(validTrackingNumber(raw)).toBe(false);
      expect(detectCarrierMatch(raw).confidence).toBe('none');
    }
  });
});

describe('the detection engine', () => {
  it('selects a carrier only when exactly one rule claims high confidence', () => {
    expect(detectCarrier('RA999999987CH')).toBe('swiss-post');
    expect(detectCarrierMatch('RA999999987CH')).toMatchObject({ carrier: 'swiss-post', confidence: 'high' });
    expect(detectCarrierMatch('')).toEqual({ carrier: 'unknown', confidence: 'none', candidates: [], preferred: [] });
  });

  it('rejects a number whose declared checksum does not verify', () => {
    expect(detectCarrier('RA999999989CH')).toBe('unknown');
    expect(isValidMondialRelayBarcode('12123999999999999999999987')).toBe(true);
    expect(isValidMondialRelayBarcode('12123999999999999999999985')).toBe(false);
  });

  it('checks the Hermes digit before offering Hermes for a 14-digit number', () => {
    expect(isValidHermesParcelNumber('12345678901231')).toBe(true);
    expect(isValidHermesParcelNumber('12345678901234')).toBe(false);
    expect(isValidHermesParcelNumber('1234567890123')).toBe(false);
    expect(detectCarrierMatch('12345678901231').candidates).toContain('hermes-de');
    expect(detectCarrierMatch('12345678901234').candidates).not.toContain('hermes-de');
  });

  it('suggests Hermes first for fourteen digits from 022 with a passing Hermes digit, wherever the parcel comes from', () => {
    for (const number of ['02200000000002', '02270000000012', '02299999999992']) {
      const detected = detectCarrierMatch(number);
      expect(detected, number).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['hermes-de'] });
      expect(detected.candidates?.[0], number).toBe('hermes-de');
      for (const countryHint of [undefined, 'DE', 'IT']) expect(recognitionAskedCarriers(number, { countryHint })[0], number).toBe('hermes-de');
    }
    for (const number of ['02200000000003', '02300000000009']) expect(detectCarrierMatch(number).preferred ?? [], number).not.toContain('hermes-de');
  });

  it('offers Hermes for a barcode starting 0 typed after another zero, and asks it first in Germany', () => {
    expect(detectCarrierMatch('001234567890128')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch('001234567890128').candidates).toContain('hermes-de');
    expect(recognitionAskedCarriers('001234567890128', { countryHint: 'DE' })[0]).toBe('hermes-de');
    for (const number of ['001234567890129', '012345678901231', '0001234567890128']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('hermes-de');
    }
  });

  it('offers GLS for a 12-digit number only when its check digit passes', () => {
    // 11 digits, weights 3-1 from the right plus one: 12345999998 → 1.
    expect(isValidGlsParcelNumber('123459999981')).toBe(true);
    expect(isValidGlsParcelNumber('123459999989')).toBe(false);
    expect(isValidGlsParcelNumber('12345999998')).toBe(false);
    expect(detectCarrierMatch('123459999981').candidates).toEqual(expect.arrayContaining(['gls-ch', 'gls-de', 'gls-fr']));
    expect(detectCarrierMatch('123459999989').candidates).not.toContain('gls-de');
    // 11 digits are the same parcel number without its check digit.
    expect(detectCarrierMatch('12345999998').candidates).toEqual(expect.arrayContaining(['gls-ch', 'gls-de', 'gls-fr']));
  });

  it("offers GLS for GLS Denmark's own numbers, twelve digits from 0 with a GS1 check digit", () => {
    // The group's check digit adds one to the GS1 sum, so a Danish number never passes it.
    expect(isValidGlsParcelNumber('043918274651')).toBe(false);
    expect(detectCarrierMatch('043918274651').candidates[0]).toBe('gls-de');
    // A number that also passes DHL's check keeps DHL beside it, both ahead of the unchecked rules.
    expect(detectCarrierMatch('022751390841').candidates.slice(0, 2)).toEqual(['dhl', 'gls-de']);
    expect(detectCarrierMatch('043918274651').candidates).not.toContain('gls-ch');
    // Another check digit, or another first digit, is no Danish number.
    expect(detectCarrierMatch('043918274652').candidates).not.toContain('gls-de');
    expect(detectCarrierMatch('143918274658').candidates).not.toContain('gls-de');
  });

  it('keeps GLS to its 11- and 12-digit parcel numbers', () => {
    expect(detectCarrierMatch('123459999981').candidates).toEqual(expect.arrayContaining(['gls-ch', 'gls-de']));
    expect(detectCarrierMatch('1234567890123').candidates).not.toEqual(expect.arrayContaining(['gls-ch']));
    expect(detectCarrierMatch('12345678901234').candidates).not.toEqual(expect.arrayContaining(['gls-de']));
  });

  it('lists the carrier a depot prefix points to first, without selecting it', () => {
    // DPD numbers start with the depot that printed the label: 0600-0619 is
    // DPD Switzerland, 10xx DPD France. Other 14-digit carriers stay candidates.
    expect(detectCarrierMatch('06080000000002')).toMatchObject({
      carrier: 'unknown', confidence: 'low', preferred: ['dpd'],
      candidates: ['dpd', 'dpd-fr', 'chronopost', 'ciblex', 'seur', 'brt', 'dhl-ecommerce-uk', 'dpd-at', 'dpd-be', 'dpd-de', 'dpd-group', 'dpd-hu', 'dpd-nl',
        'dpd-pl', 'dpd-pt', 'dpd-uk', 'gls-nl', 'jadlog'],
    });
    // DPD Switzerland's forms ask for numbers starting with 060.
    for (const number of ['06000000000003', '06030000000002', '06190000000001']) {
      expect(detectCarrierMatch(number)).toMatchObject({ confidence: 'low', preferred: ['dpd'] });
    }
    expect(detectCarrierMatch('10009999999980')).toMatchObject({
      carrier: 'unknown', confidence: 'low', preferred: ['dpd-fr'],
    });
    expect(detectCarrierMatch('10009999999980').candidates[0]).toBe('dpd-fr');
    // DPD Austria's depot codes prefer it; a code its depot list skips stays a plain DPD shape.
    expect(detectCarrierMatch('06200000000002')).toMatchObject({ confidence: 'low', preferred: ['dpd-at'] });
    expect(detectCarrierMatch('06310000000002')).toMatchObject({ confidence: 'low', preferred: [] });
  });

  it('reads a number out of a pasted carrier link', () => {
    // Swiss Post's old and current tracking links, and the address its search box opens, name
    // Swiss Post even for an item another post numbered; other post.ch pages do not.
    for (const link of ['https://service.post.ch/ekp-web/ui/entry/search/RA123456785IR',
      'https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA123456785IR&lang=de',
      'https://mys.post.ch/my-consignments/deeplink-search?formattedParcelCodes=RA123456785IR&lang=fr',
      'https://service.post.ch/ekp-web/external/view/RA123456785IR?lang=it']) {
      expect(parseTrackingInput(link), link)
        .toMatchObject({ trackingNumber: 'RA123456785IR', carrier: 'swiss-post', source: 'link' });
    }
    expect(parseTrackingInput('https://www.post.ch/de/empfangen/sendung-verfolgen?formattedParcelCodes=RA123456785IR').carrier)
      .not.toBe('swiss-post');
    // Codes a link joins with a space are several, and the first is read, as after a comma; groups printed apart stay one number.
    expect(parseTrackingInput('https://www.post.ch/swisspost-tracking?formattedParcelCodes=RA123456785IR%20RA987654326IR&lang=de'))
      .toMatchObject({ trackingNumber: 'RA123456785IR', carrier: 'swiss-post', source: 'link' });
    expect(parseTrackingInput('https://www.post.ch/swisspost-tracking?formattedParcelCodes=99.60.123456.12345678+99.60.123456.12345679')
      .trackingNumber).toBe('99.60.123456.12345678');
    expect(parseTrackingInput('https://www.post.ch/swisspost-tracking?formattedParcelCodes=99%2060%20123456%2012345678').trackingNumber)
      .toBe('99 60 123456 12345678');
  });

  it('keeps a percent escape apart from the characters after it', () => {
    // Read raw, "%3D201234567" would be WeDo's "3D201234567".
    for (const input of ['https://shop.example/help?nodeId%3D201234567',
      'https://shop.example/help?nodeId%2F201234567',
      'https://shop.example/r?u=https%3A%2F%2Fshop.example%2Fhelp%3Fx%3D1%26nodeId%3D201234567%26qid%3D9',
      'shop.example/help?nodeId%3D201234567',
      'Your parcel https://shop.example/help?tracking%3D201234567 is on its way']) {
      expect(parseTrackingInput(input), input).toMatchObject({ trackingNumber: '', carrier: 'unknown', source: 'none' });
    }
    expect(parseTrackingInput('https://shop.example/track/RA123456785IR%E0%A4%A'))
      .toMatchObject({ trackingNumber: 'RA123456785IR', source: 'text' });
  });

  it('reads the links Transpress and CVC tracking forms open', () => {
    for (const link of ['https://transpress.bg/bg/prosledjavane?track-number=123456789',
      'https://www.transpress.bg/en/prosledjavane/?track-number=123456789']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '123456789', carrier: 'transpress', source: 'link' });
    }
    expect(parseTrackingInput('https://my.e-cvc.bg/track?wb=123456789&checkit=%D0%9F%D1%80%D0%BE%D0%B2%D0%B5%D1%80%D0%B8'))
      .toMatchObject({ trackingNumber: '123456789', carrier: 'cvc', source: 'link' });
    for (const link of ['https://transpress.bg/bg/search/?track-number=123456789', 'https://my.e-cvc.bg/login?wb=123456789']) {
      expect(parseTrackingInput(link).carrier, link).not.toMatch(/^(?:transpress|cvc)$/);
    }
  });

  it('reads a GETOnline link on the shared host as SkyNet only for its own stid', () => {
    for (const link of ['https://tracking.frontierforce.com/go/plm-tracking?stid=skynet&cn=ZZ0000000000',
      'https://tracking.frontierforce.com/go/plm-tracking?cn=ZZ0000000000&stid=skynet']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: 'ZZ0000000000', carrier: 'skynet-worldwide', source: 'link' });
    }
    for (const link of ['https://tracking.frontierforce.com/go/plm-tracking?stid=rr&cn=1000000001',
      'https://tracking.frontierforce.com/go/plm-tracking?stid=skynetx&cn=1000000001',
      'https://tracking.frontierforce.com/go/plm-tracking?cn=1000000001']) {
      expect(parseTrackingInput(link)?.carrier, link).not.toBe('skynet-worldwide');
    }
  });

  it.each(['PH999999999980', 'SPXPH999999999980'])(
    'reads the SPX Philippines portal bare query: %s', (number) => {
      expect(parseTrackingInput(`https://spx.ph/track?${number}`)).toMatchObject({
        trackingNumber: number, carrier: 'spx-ph', confidence: 'high', source: 'link',
      });
    },
  );

  it('names SPX Express Brazil for BR and thirteen characters, from a number or its tracker links', () => {
    for (const number of ['BR250471826359A', 'BR2504718263591']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'spx-br', confidence: 'high' });
    }
    for (const number of ['BR25047182635', 'BR250471826359AB', 'RB250471826359A']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('spx-br');
    }
    for (const link of ['https://spx.com.br/track?BR250471826359A', 'spx.com.br/track?BR250471826359A',
      'Seu pedido: www.spx.com.br/detail/BR250471826359A.']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: 'BR250471826359A', carrier: 'spx-br', source: 'link' });
    }
  });

  it('reads a letter O among SPX Express Brazil\'s twelve digits as a zero', () => {
    for (const [typed, number] of [['BR2613579246O8A', 'BR261357924608A'], ['br 26135792468o u', 'BR261357924680U'], ['BRO61357924680O', 'BR061357924680O']] as const) {
      expect(normalizeTrackingNumber(typed), typed).toBe(number);
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'spx-br', confidence: 'high' });
    }
    // Only between BR and the last character, at SPX's own length: anything else stays as typed.
    for (const typed of ['BR261357924680O', 'BR2613579246O8', 'BR2613579246O8AB', 'RB2613579246O8A']) {
      expect(normalizeTrackingNumber(typed), typed).toBe(typed);
    }
  });

  it('reads a link printed without its scheme only on a host a link rule names', () => {
    expect(parseTrackingInput('(spx.ph/track?PH407182635901)')).toMatchObject({
      trackingNumber: 'PH407182635901', carrier: 'spx-ph', source: 'link',
    });
    for (const text of ['example.com/track?PH407182635901', 'a@spx.ph/track?PH407182635901', 'spx.ph.example.com/track?PH407182635901']) {
      expect(parseTrackingInput(text).source, text).not.toBe('link');
    }
  });

  it('decodes an SPX bare query without admitting another path, host or query syntax', () => {
    expect(parseTrackingInput('https://spx.ph/track?%50%48999999999980')).toMatchObject({
      trackingNumber: 'PH999999999980', carrier: 'spx-ph', source: 'link',
    });
    for (const url of [
      'https://spx.ph/other?PH999999999980',
      'https://spx.ph.example.com/track?PH999999999980',
      'https://spx.ph/track?unknown=PH999999999980',
      'https://spx.ph/track?PH999999999980&PH000000000002',
      'https://spx.ph/track?PH999999999980%2CPH000000000002',
    ]) {
      expect(parseTrackingInput(url).carrier).not.toBe('spx-ph');
    }
  });

  it('reads a trans-o-flex barcode, but no shipper reference, from a guest tracker link', () => {
    for (const query of [
      'type=barcode&ref=100000000000000004900000',
      'ref=100000000000000004900000&type=barcode&zip=00000&streetno=0',
    ]) {
      expect(parseTrackingInput(`https://www.trans-o-flex.com/sendungsverfolgung/tracking?${query}`)).toMatchObject({
        trackingNumber: '100000000000000004900000', carrier: 'trans-o-flex', source: 'link',
      });
    }
    // The form trans-o-flex support quotes: eleven digits, a hyphen and thirteen.
    expect(parseTrackingInput('https://www.trans-o-flex.com/sendungsverfolgung/tracking?ref=10000000000-0000004900000&type=barcode'))
      .toMatchObject({ trackingNumber: '10000000000-0000004900000', carrier: 'trans-o-flex', source: 'link' });
    expect(parseTrackingInput('https://www.trans-o-flex.com/sendungsverfolgung/tracking?ref=ABC-0001&type=ref').carrier)
      .not.toBe('trans-o-flex');
  });

  it('binds Nova Poshta through the current official tracking path', () => {
    expect(parseTrackingInput('https://novaposhta.ua/en/tracking/59099999999980/')).toMatchObject({
      trackingNumber: '59099999999980', carrier: 'nova-poshta', confidence: 'high', source: 'link',
    });
  });

  it.each(['87099999999990', '870999999999961'])('selects La Poste for numeric tracked mail: %s', (number) => {
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'la-poste', confidence: 'high' });
    expect(parseTrackingInput(`Suivi : ${number}`)).toMatchObject({
      trackingNumber: number, carrier: 'la-poste', confidence: 'high', source: 'text',
    });
    expect(parseTrackingInput(`https://www.laposte.fr/outils/suivre-vos-envois?code=${number}`))
      .toMatchObject({ trackingNumber: number, carrier: 'la-poste', source: 'link' });
  });

  it.each([
    'Tracking number: 12345678901',
    'Tracking number 12345678901',
    'Your tracking number is 12345678901.',
    'tracking no. 12345678901',
    'Tracking ID: 12345678901',
    'Tracking: 12345678901',
    'track 12345678901',
    'Parcel number: 12345678901',
    'Shipment tracking number: 12345678901',
    'Tracking update. Your parcel number 12345678901 leaves today',
  ])('reads the number a label introduces: %s', (text) => {
    expect(parseTrackingInput(text)).toMatchObject({ trackingNumber: '12345678901', source: 'text', confidence: 'low' });
  });

  it.each([
    'Votre numéro de suivi est le 12345678.',
    'Votre colis n°12345678 arrive demain',
    'Ihre Sendungsnummer lautet 12345678.',
    'Dein Paket mit der Sendungsnummer 12345678 kommt morgen',
    'Su número de seguimiento es 12345678',
    'Il tuo numero di tracciamento è 12345678',
    'O código de rastreio é 12345678',
    'Twój numer przesyłki: 12345678 jest w drodze',
    'Je zending 12345678 is onderweg',
  ])('reads the number a label introduces in other languages: %s', (text) => {
    expect(parseTrackingInput(text)).toMatchObject({ trackingNumber: '12345678', source: 'text', confidence: 'low' });
  });

  it('reads the number after a label that names its carrier', () => {
    // Synthetic number.
    for (const text of [
      'N° de suivi DPD : 12345678901234', 'Numéro de colis DPD : 12345678901234', 'Votre numéro de suivi DPD est le 12345678901234',
      'Suivi DPD : 12345678901234', 'Votre colis DPD n° 12345678901234', 'Numéro de colis GLS : 12345678901234',
      'Numéro de suivi Mondial Relay : 12345678901234', 'Numéro de suivi Colis Privé : 12345678901234',
      'Sendungsnummer DHL: 12345678901234', 'Tracking number UPS: 12345678901234', "Numéro d'expédition : 12345678901234",
      // Words the catalog names no carrier by leave the search to a later label.
      'Suivi de votre colis : 12345678901234', 'Numéro de suivi de votre colis : 12345678901234',
    ]) expect(keywordNumberInText(text), text).toBe('12345678901234');
    for (const text of [
      'Suivi Commande : 12345678901234', 'Numéro de colis suivant : 12345678901234', 'Votre colis Commande n° 12345678901234',
      "Frais d'expédition : 4,90 €", "Date d'expédition : 12/11/2026", "Date d'expédition : 2026-11-12", 'Expédition du 12.11.2026',
      "Adresse d'expédition : 12 rue des Lilas", "Délai d'expédition : 2 à 3 jours", 'Service colis DPD : 01 23 45 67 89',
    ]) expect(keywordNumberInText(text), text).toBeUndefined();
  });

  it("reads a number under its carrier's name only when the number fits that carrier", () => {
    // Synthetic numbers. A shop's order table prints its carrier's name above the number; an email reader can join the two with a colon.
    for (const text of ['DPD: 01234567890128', 'Transporteur DPD : 01234567890128.', 'Your order\nCarrier\nDPD\n01234567890128\n']) {
      expect(keywordNumberInText(text), text).toBe('01234567890128');
    }
    expect(keywordNumberInText('Colissimo : 6A12345678901')).toBe('6A12345678901');
    // The name narrows the number's carriers to the brand's networks and names the one its shape prefers.
    expect(parseTrackingInput('DPD: 01234567890128')).toMatchObject({ trackingNumber: '01234567890128', source: 'text', carrier: 'dpd-de', confidence: 'high' });
    expect(parseTrackingInput('DPD: 01234567890128').candidates).toContain('dpd');
    // A phone line, a name that is no carrier's, a name inside a sentence, two numbers, and a number in another carrier's shape.
    for (const text of [
      'DPD: 0800 123 456', 'DPD: 0800123456', 'UPS: 1-800-742-5877', 'Order: 01234567890128', 'Sent by DPD\n01234567890128',
      'DPD: 01234567890128 or 01234567890135', 'DPD: LX12345678',
    ]) expect(keywordNumberInText(text), text).toBeUndefined();
  });

  it("reads an entry that is a carrier's name and a number its shape fits, either first, apart or glued", () => {
    // Synthetic number: a DPD parcel number with a German depot and a valid check character.
    for (const entry of ['01234567890128DPD', '01234567890128 DPD', 'DPD 01234567890128', 'DPD01234567890128', 'dpd 01234567890128', 'DPD - 01234567890128']) {
      expect(parseTrackingInput(entry), entry).toMatchObject({ trackingNumber: '01234567890128', source: 'text', carrier: 'dpd-de', confidence: 'high' });
    }
    // A word that is no carrier's name, a name the number's shape does not fit, and a phone number name no carrier.
    for (const entry of ['Order 01234567890128', 'Parcel 01234567890128', 'UPS 01234567890128', 'DPD 0800123456']) {
      expect(parseTrackingInput(entry), entry).toMatchObject({ carrier: 'unknown' });
      expect(parseTrackingInput(entry).confidence, entry).not.toBe('high');
    }
    // A name and number a carrier's rule already reads whole keep that reading.
    expect(parseTrackingInput('BRT123456789012')).toMatchObject({ trackingNumber: 'BRT123456789012', candidates: ['brt'] });
  });

  it('names the carrier a label names, by the words before it, after it or as the label', () => {
    // Synthetic numbers: a DPD parcel number with a German depot and a valid check character, and twelve digits FedEx's shape fits.
    const dpd = '01234567890128';
    const fedex = '123456789012';
    expect(detectCarrierMatch(dpd, { inText: true })).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['dpd-de'] });
    expect(detectCarrierMatch(fedex, { inText: true })).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    for (const text of [`DPD tracking number: ${dpd}`, `Your DPD tracking number: ${dpd}`, `N° de suivi DPD : ${dpd}`, `DPD: ${dpd}`,
      `Order shipped\nDPD parcel number ${dpd}`]) {
      const match = keywordNumberMatchInText(text);
      expect(match, text).toMatchObject({ trackingNumber: dpd, source: 'text', carrier: 'dpd-de', confidence: 'high', preferred: ['dpd-de'] });
      // Only the brand's networks stay candidates.
      expect(match!.candidates.every((carrier) => carrier.startsWith('dpd')), text).toBe(true);
    }
    // A label that names no carrier leaves detection as it is; so does a name the number's shape does not fit.
    expect(keywordNumberMatchInText(`Tracking number: ${dpd}`)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(keywordNumberMatchInText(`Your tracking number: ${dpd}`)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(keywordNumberMatchInText(`Royal Mail tracking number: ${dpd}`)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    // A number a carrier surely issues keeps that carrier.
    expect(keywordNumberMatchInText('DPD tracking number: 1Z999AA10123456784')).toMatchObject({ carrier: 'ups', confidence: 'high' });
    expect(keywordNumberMatchInText('Nothing to read here')).toBeUndefined();

    // A line that starts with the carrier's name and ends with its number, as a marketplace prints its delivery option.
    for (const text of [`FedEx Fulfilled by Example Shop - Standard Shipping: ${fedex}`, `FedEx: ${fedex}`,
      `Your order is on its way\n  FedEx Fulfilled by Example Shop - Standard Shipping: ${fedex}\nThanks`]) {
      expect(keywordNumberInText(text), text).toBe(fedex);
      expect(keywordNumberMatchInText(text), text).toMatchObject({ trackingNumber: fedex, carrier: 'fedex', confidence: 'high' });
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: fedex, carrier: 'fedex', source: 'text' });
    }
    // No name, a name inside the line, another kind of number, a phone line, more after the number, or a number in no
    // shape of the named carrier's.
    for (const text of [`Standard Shipping: ${fedex}`, `Fulfilled by FedEx - Standard Shipping: ${fedex}`,
      `FedEx Fulfilled by Example Shop - Order: ${fedex}`, `FedEx Customer Service: ${fedex}`, `FedEx Ground - Total: ${fedex}`,
      'FedEx Support - Phone: 0800123456', `FedEx Fulfilled by Example Shop - Standard Shipping: ${fedex} (2 items)`,
      'FedEx Fulfilled by Example Shop - Standard Shipping: LX12345678']) {
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
  });

  it("reads no tax number after its label, though it has a tracking number's shape", () => {
    // Synthetic numbers in the shape of Amazon's, a country's code and ten digits, as Belgium's, Poland's and Slovakia's VAT numbers are written.
    expect(detectCarrierMatch('BE0123456789')).toMatchObject({ carrier: 'amazon-logistics', confidence: 'high' });
    for (const text of [
      'Acme BV\nBTW: BE0123456789', 'BTW BE0123456789', 'VAT No.: BE0123456789', 'N° TVA intracommunautaire : BE0123456789',
      'BTW-nummer: BE0123456789', 'USt-IdNr.: BE0123456789', 'NIP: PL1234567890', 'IČ DPH: SK1234567890', 'DIČ: CZ1234567890', 'CUI: RO1234567890',
    ]) {
      expect(recognizedNumberInText(text), text).toBeUndefined();
      expect(parseTrackingInput(text), text).toMatchObject({ carrier: 'unknown', candidates: [] });
    }
    // The same number printed elsewhere, and another number after it, are read; a label on another line labels nothing here.
    expect(recognizedNumberInText('BTW: BE0123456789\nTracking: BE0123456789')).toBe('BE0123456789');
    expect(recognizedNumberInText('BTW: BE0123456789, your parcel PL9999999999')).toBe('PL9999999999');
    expect(followsTaxLabel('Prices incl. VAT\nBE0123456789', 17)).toBe(false);
    expect(followsTaxLabel('VAT reg. no. BE0123456789', 13)).toBe(true);
  });

  it("reads no company number after a register's label, as a business's legal footer prints it", () => {
    // Synthetic: a Swedish company number written with its country's code, the shape of Amazon's numbers.
    expect(detectCarrierMatch('SE0123456789')).toMatchObject({ carrier: 'amazon-logistics', confidence: 'high' });
    for (const text of [
      'Handelsregister: SE0123456789', 'Company number: SE0123456789', 'Registre du commerce: SE0123456789', 'Org.nr SE0123456789',
      'Acme AB\nOrg. nr. SE0123456789\nVAT: SE012345678901', 'Company Reg. No. SE0123456789', 'Registered number: SE0123456789',
      'KvK-nummer: NL0123456789', 'RCS Paris B FR0123456789', 'Registergericht: Amtsgericht München HRB DE0123456789',
      'Organisationsnummer: SE0123456789', 'KRS: PL0123456789', 'REGON PL0123456789',
    ]) {
      expect(recognizedNumberInText(text), text).toBeUndefined();
      expect(parseTrackingInput(text), text).toMatchObject({ carrier: 'unknown', candidates: [] });
    }
    // A shipping label stays read, and so does a number after a word that only names a company.
    for (const text of ['Sendungsnummer: SE0123456789', 'Delivery company DPD SE0123456789', 'Company: SE0123456789 tracking']) {
      expect(recognizedNumberInText(text), text).toBe('SE0123456789');
    }
    expect(followsTaxLabel('Our organisation ships SE0123456789', 23)).toBe(false);
  });

  it("reads no country code and ten digits that a hyphen and a digit continue, as a firm's number in a footer", () => {
    // Synthetic: a firm's own number in Amazon's shape, printed with one more digit after a hyphen.
    for (const text of ['Acme GmbH · DE0123456789-1', 'Acme GmbH\nDE0123456789-1\nwww.example.com', 'ID DE 01234 56789-1']) {
      expect(recognizedNumberInText(text), text).toBeUndefined();
      expect(parseTrackingInput(text).carrier, text).not.toBe('amazon-logistics');
    }
    // The same number printed whole elsewhere is read, and so is one a spaced dash or a word follows.
    expect(recognizedNumberInText('Acme GmbH DE0123456789-1\nTracking: DE0123456789')).toBe('DE0123456789');
    expect(recognizedNumberInText('Your parcel DE0123456789 - 1 item')).toBe('DE0123456789');
    expect(recognizedNumberInText('Your parcel DE0123456789-Amazon')).toBe('DE0123456789');
  });

  it('reads the number after a Russian or Chinese label', () => {
    for (const text of ['Трек-номер: 1234567899', 'трек номер 1234567899', 'Номер отслеживания: 1234567899', 'Номер отправления: 1234567899',
      'ШПИ: 1234567899', 'Почтовый идентификатор 1234567899', '运单号：1234567899', '快递单号: 1234567899', '物流单号 1234567899',
      '追踪号：1234567899', '運單號：1234567899', '您的运单号是 1234567899', '运单号为：1234567899']) {
      expect(keywordNumberInText(text), text).toBe('1234567899');
    }
    // An order number is no tracking number, and a word that only ends like a label is none.
    for (const text of ['订单号: 1234567899', '运单状态 1234567899', 'Автотрек-номер 1234567899']) {
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
  });

  it('reads no phone number after a label, nor the number of a service line', () => {
    for (const text of ['Service colis : 01 23 45 67 89', 'Votre colis : 01.23.45.67.89', 'Service colis : 0123456789', 'Kundenservice Paket: 1234567899']) {
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
    expect(keywordNumberInText('Service de suivi : 1234567899')).toBe('1234567899');
    // Synthetic numbers. A phone number ends no search: a later label's number is read.
    expect(keywordNumberInText('Votre colis : 01 23 45 67 89\nTracking number: 1234567')).toBe('1234567');
    expect(parseTrackingInput('Votre colis : 01.23.45.67.89\nTracking number: 1234567')).toMatchObject({ trackingNumber: '1234567', source: 'text' });
  });

  it('reads no host name after a tracking word, as a mailing tool’s click domain puts one, but a number in a link’s path', () => {
    // Synthetic hosts and numbers.
    for (const input of [
      'https://clicktracking-ab1.email-examplebrand.com/c/x',
      'https://tracking-ab1.example.com/c/x',
      'clicktracking-ab1.email-examplebrand.com',
      'https://shop.example/r/tracking-ab1.email-examplebrand.com',
      'tracking: ab1.email-examplebrand.com',
      'Tracking number: AB12.example.co.uk',
    ]) {
      expect(parseTrackingInput(input), input).toMatchObject({ trackingNumber: '', source: 'none' });
      expect(keywordNumberInText(input), input).toBeUndefined();
    }
    // A host ends no search: a later label's number is read.
    expect(parseTrackingInput('https://clicktracking-ab1.email-examplebrand.com/c/x\nTracking number: 1234567'))
      .toMatchObject({ trackingNumber: '1234567', source: 'text' });
    expect(parseTrackingInput('https://shop.example/tracking-1ZDEMO202600000001')).toMatchObject({ trackingNumber: '1ZDEMO202600000001' });
    expect(keywordNumberInText('Tracking: 123456789012.3')).toBe('123456789012.3');
  });

  it('reads the groups a number prints apart in a message', () => {
    expect(parseTrackingInput('Your tracking number is 1Z 999 AA1 01 2345 6784 and it ships today'))
      .toMatchObject({ trackingNumber: '1Z 999 AA1 01 2345 6784', carrier: 'ups', confidence: 'high', source: 'text' });
    expect(parseTrackingInput('Shipped today: 1Z999 AA1 0123456784, 2 boxes'))
      .toMatchObject({ trackingNumber: '1Z999 AA1 0123456784', carrier: 'ups', confidence: 'high' });
    for (const text of ['Votre colis numéro 1234 5678 9012 sera livré demain', 'Sendungsnummer 1234 5678 9012 wird morgen zugestellt.']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '123456789012', source: 'text' });
    }
    // A long number keeps no short one after it, and short groups that make no number are none.
    expect(parseTrackingInput('Tracking 1234567899 12 Teile').trackingNumber).toBe('1234567899');
    for (const text of ['Parcel 12 34 or so', 'Colis 123 45 euros']) expect(parseTrackingInput(text).source, text).toBe('none');
  });

  it('reads the groups after a label together where a carrier surely claims them, and no more of them than it does', () => {
    // Synthetic numbers.
    for (const [groups, number, carrier] of [
      ['Z 123 4567 890', 'Z1234567890', 'packeta'], ['RA 00012345678', 'RA00012345678', 'poste-italiane'],
      ['YT 2512 3456 7890 1234', 'YT2512345678901234', 'yunexpress'], ['3S ABCD 123456789', '3SABCD123456789', 'spring-gds'],
      ['6A 12345 67890 5', '6A12345678905', 'la-poste'], ['9400 1112 0255 5500 0000 08', '9400111202555500000008', 'usps'],
      ['4209 0210 9400 1112 0255 5500 0000 08', '420902109400111202555500000008', 'usps'],
    ] as const) {
      for (const text of [`Tracking number: ${groups}`, `Hello,\nTracking number: ${groups} for your 2 orders`, `Tracking number: ${groups} 12 boxes`]) {
        const read = parseTrackingInput(text);
        expect({ ...read, trackingNumber: read.trackingNumber.replaceAll(' ', '') }, text)
          .toMatchObject({ trackingNumber: number, carrier, confidence: 'high', source: 'text' });
      }
    }
    // A count that would make the number another carrier's is no group of it.
    for (const text of ['Tracking number: CC10 0001 234 2 boxes', 'Tracking number: CC1 000 012 34 1 of 2']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: 'CC100001234', confidence: 'low' });
    }
    // A later label's groups don't take the first one's place, nor are a phone's joined to a number a carrier knows.
    expect(parseTrackingInput('Tracking number: AB12345678\nPaket DE89 3704 0044 0532 0130 00').trackingNumber).toBe('AB12345678');
    expect(parseTrackingInput('Tracking: H1234567 030 12345678').trackingNumber).toBe('H1234567');
    expect(parseTrackingInput('TRACKING NUMBER: S01234567 REF 100234567').trackingNumber).toBe('S01234567');
    expect(parseTrackingInput('Tracking number: C80 000 123 456 1234567890').carrier).not.toBe('canpar');
    expect(parseTrackingInput('UPS numbers start with 1Z followed by your 18. Tracking number: 123456789012').trackingNumber).toBe('123456789012');
    // Nor one more group, where fewer are as surely a number: DHL's has no one length.
    expect(parseTrackingInput('Sendungsnummer: JJD 0003 9000 0012 3456 7890 2 Pakete').confidence).not.toBe('high');
    expect(parseTrackingInput('Sendungsnummer: JJD 0003 9000 0012 3456 7890')).toMatchObject({ trackingNumber: 'JJD00039000001234567890', carrier: 'dhl', confidence: 'high' });
    // Without a label, or in small letters, groups are words.
    for (const text of ['Room Z 123 4567 890', 'Tracking number: z 123 4567 890 pcs']) {
      expect(parseTrackingInput(text).confidence, text).not.toBe('high');
    }
  });

  it('takes no word after a postal number for its country', () => {
    for (const text of ['Your parcel RR123456785 is on its way.', 'El envío RR123456785 de Correos', 'Parcel RR123456785 at the door', 'El envío RR123456785 se ha entregado', 'Colis RR123456785 au point relais', 'Paket RR123456785 am Montag']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: 'RR123456785', source: 'text' });
    }
    for (const [text, number] of [
      ['Your parcel RR123456785 DE has left', 'RR123456785 DE'], ['Your parcel rr123456785de has left', 'rr123456785de'],
      ['Your parcel rr123456785 fr has left', 'rr123456785 fr'], ['rr 123 456 785 de', 'rr 123 456 785 de'],
      ['Suivi : RR 123 456 785 fr', 'RR 123 456 785 fr'], ['tracking number rr123456785 de, thanks', 'rr123456785 de'],
      // Typed in small letters, or with one capital, the number has its country before any word.
      ['rr123456785 DE Correos', 'rr123456785 DE'], ['Rr 123 456 785 DE Delivered today', 'Rr 123 456 785 DE'],
      ['rr123456785 SE Postnord', 'rr123456785 SE'], ['rr123456785 de ist unterwegs', 'rr123456785 de'], ['RR123456785 De ist unterwegs', 'RR123456785 De'],
      // In capitals too where nothing else can be read.
      ['RR123456785 de ist unterwegs', 'RR123456785 de'], ['Paket RR 123 456 785 de ist da', 'RR 123 456 785 de'],
    ] as const) expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: number, confidence: 'high' });
  });

  it('reads a number inside the punctuation it was copied with', () => {
    for (const text of ['1234567891,', '(1234567891)', '"1234567891"', '„1234567891“', '• 1234567891', '#1234567891', '[1234567891];']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '1234567891', source: 'number' });
    }
    // A shop's order, brackets that are part of a number, and marks alone.
    for (const [text, number] of [['#1234', ''], ['123456789012(8)', '123456789012(8)'], ['()', ''], ['"1"', '']] as const) {
      expect(parseTrackingInput(text).trackingNumber, text).toBe(number);
    }
  });

  it('reads a number between the underscores a mail app marks a link’s words with, and leaves one inside a word', () => {
    // Synthetic numbers and hosts.
    for (const [text, number] of [
      ['_1ZDEMO202600000001[https://shop.example/_t/c/A1B2]', '1ZDEMO202600000001'], ['_1ZDEMO202600000001_', '1ZDEMO202600000001'],
      ['Tracking: _384756102938_', '384756102938'], ['see 1ZDEMO202600000001_A1 for details', ''], ['BTS_1234567890', 'BTS_1234567890'],
      ['https://shop.example/a?ref=_1ZDEMO202600000001', ''],
    ] as const) expect(parseTrackingInput(text).trackingNumber, text).toBe(number);
  });

  it("reads no bank account and no scan's date as an Amazon number", () => {
    // Accounts from the IBAN registry's own examples.
    for (const [text, number] of [
      ['IBAN: DE89 3704 0044 0532 0130 00\nSendungsnummer: 00340434161094042557', '00340434161094042557'],
      ['IBAN BE68 5390 0754 7034', ''],
      ['Leipzig, DE 24.12.2026 10:30\n1Z999AA10123456784', '1Z999AA10123456784'],
      ['London, UK 2026-09-30 23:59 Parcel 1Z999AA10123456784', '1Z999AA10123456784'],
      ['1 parcel to Lyon, FR\n0123456789 is our phone number', ''],
    ] as const) {
      expect(recognizedNumberInText(text) ?? '', text).toBe(number);
      expect(parseTrackingInput(text).carrier, text).not.toBe('amazon-logistics');
    }
    // Nor as any other: its label says what it is.
    for (const text of ['IBAN BE68 5390 0754 7034', 'IBAN: DE89 3704 0044 0532 0130 00', 'IBAN BE68539007547034']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '', source: 'none' });
    }
    // Amazon's own digits are read in groups, whole beside another number, and after a country's letters.
    for (const [text, number] of [
      ['Your parcel: FR 0000-000001', 'FR 0000-000001'], ['Parcel DE1234567890 2 items', 'DE1234567890'], ['PL 99 99 99 99 99, today', 'PL 99 99 99 99 99'],
    ] as const) expect(recognizedNumberInText(text), text).toBe(number);
  });

  it('joins no two numbers, nor a number and the date, phone or postcode beside it', () => {
    for (const [text, number] of [
      // Two numbers name none, as "or" between them says; a label's first number stays its own.
      ['01234567890128\n01234567890135', ''], ['384756102938 384756102949', ''], ['5555666677 and 7777888899', ''],
      ['Tracking 01234567890128 01234567890135', '01234567890128'],
      ['1234567899 04.12.2026', '1234567899'], ['2026-12-04 1234567899', '1234567899'],
      ['20261204 1234567899', '1234567899'], ['Tracking 20261204 1234567899', '1234567899'],
      ['Votre colis 20261204 1234567899 arrive demain', '1234567899'],
      ['12345678901\n20261204', '12345678901'],
      // No calendar day, or beside a number no longer than itself, eight digits are a group. So is a day where a
      // carrier's number has one: the first of APC Overnight's, the last of SEUR's.
      ['20261204 01234567890123', '20261204 01234567890123'], ['Tracking 20261204 01234567890123', '20261204 01234567890123'],
      ['0234567890123 20261204', '0234567890123 20261204'], ['1234567890123 20261204', '1234567890123'],
      ['28001000 0999999980', '28001000 0999999980'], ['20261204 12345678', '20261204 12345678'],
      ['Tracking 1234 5678 9012 04.12.2026', '1234 5678 9012'],
      ['Tracking 01234567890128\nTel 0800 123 4567', '01234567890128'],
      // Joined, these would fit Colis Privé's and Ecoscooting's shapes for certain.
      ['515596488142\n10115 Berlin', ''], ['16497000004159 24.12.2026', '16497000004159'], ['追跡番号：810-12345675　１２月２４日お届け', '810-12345675'],
    ] as const) expect(parseTrackingInput(text).trackingNumber, text).toBe(number);
    // One number in groups stays whole, over a line break too.
    for (const text of ['1111 2222 3333 4444', '1111 2222\n3333 4444', '0034 0434 1610 9404 2557']) {
      expect(parseTrackingInput(text).trackingNumber, text).toBe(text);
    }
  });

  it('takes no number from a label that offers two, nor a date', () => {
    for (const text of ['Tracking number 5555666677 or 7777888899', 'Sendung 12.10.2026', 'Votre colis du 12/10/2026',
      'Tracking 1234 5678 or 9999 8888', 'Suivi colis 12 10 2026 merci',
      // Year first too, whether the label is the whole entry or starts a sentence.
      "Date d'envoi : 2026-11-12", 'Fecha de envío: 2026-11-12', 'Data di spedizione: 2026-11-12', 'Tracking: 2026-11-12',
      "Date d'envoi : 20261112", 'Fecha de envío: 20261112', 'Date du colis 20261112', 'Ship date 20261112',
      'Tracking: 2026/11/12', 'Tracking: 2026.11.12.', 'Tracking: 2026 11 12', 'Votre colis du 2026-11-12 arrive demain']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '', source: 'none' });
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
    const groups = ['2026', '54', '32'];
    for (const separator of [' ', '-', '.']) {
      expect(parseTrackingInput('Tracking number ' + groups.join(separator)).trackingNumber).toBe(groups.join(separator));
    }
    expect(parseTrackingInput('Tracking number 2024 02 29').source).toBe('none');
    expect(parseTrackingInput("Date d'envoi : 20261112\nNuméro de suivi : 1234567899").trackingNumber).toBe('1234567899');
    // A number of the same length is still read.
    expect(keywordNumberInText('Tracking: 20261112')).toBe('20261112');
  });

  it('reads no year a month and day follow, and goes on to a later label', () => {
    // Chinese text prints the date right after its label, with no space.
    for (const text of ['您的运单2026年11月12日已发货', '运单2026/11/12发货', '运单 2026 年 11 月 12 日', '运单号 2026年11月发货']) {
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
    // Synthetic numbers.
    expect(parseTrackingInput('运单2026年11月12日发出 运单号：781234567890123').trackingNumber).toBe('781234567890123');
    expect(keywordNumberInText('Tracking: 2026-11-12, tracking number: 1234567899')).toBe('1234567899');
    expect(keywordNumberInText('运单号：20261112')).toBe('20261112');
  });

  it('takes no word of a message or a link for a number, though its shape fits a carrier', () => {
    expect(detectCarrierMatch('ADDITIONAL').confidence).toBe('high');
    for (const text of [
      'For additional information on the scope of this notice, please contact our customer service.',
      'Psychological additionally aseptically',
      'https://shop.example/help/additional?topic=additional',
    ]) expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '', source: 'none' });
    // Typed alone, it is the number the visitor means, however many letters a carrier's rule takes.
    expect(parseTrackingInput('ADDITIONAL')).toMatchObject({ trackingNumber: 'ADDITIONAL', source: 'number' });
    expect(detectCarrierMatch('PSQWERTYUIOPA')).toMatchObject({ carrier: 'bulgarian-posts', confidence: 'high' });
    expect(parseTrackingInput(' PSQWERTYUIOPA ')).toMatchObject({ trackingNumber: 'PSQWERTYUIOPA', carrier: 'bulgarian-posts', source: 'number' });
    expect(parseTrackingInput('Votre colis PSQWERTYUIOPA est en route')).toMatchObject({ trackingNumber: '', source: 'none' });
    // A word beside a number leaves the number.
    expect(parseTrackingInput('For additional information track 1Z999AA10123456784').trackingNumber).toBe('1Z999AA10123456784');
  });

  it('takes no run mixing letter cases out of a link for a number, as a shop\'s click-tracking token holds', () => {
    // Synthetic: SpeedPAK's shape, E, then E, M, S or X, 13 digits and 13 letters or digits, its letters' case mixed.
    const run = 'Es1012345678901Ab1234567890c';
    const number = run.toUpperCase();
    expect(detectCarrierMatch(run)).toMatchObject({ carrier: 'speedpak', confidence: 'high' });
    for (const link of [
      `https://click.example.test/x/ab1-cd2-ef3/Kq3_zRt8Lm2Vx9Wb4Np7Ys1~~/AbCdEfG~/Hx7Qa9Rt-${run}-a12Bc`,
      `https://click.example.test/x/ab1-cd2-ef3/Kq3_zRt8Lm2Vx9Wb4Np7Ys1~~/AbCdEfG~/${run}/x`,
    ]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '', source: 'none' });
      expect(parseTrackingInput(`Your order is ready for pickup. ${link} Thank you.`), link).toMatchObject({ trackingNumber: '', source: 'none' });
    }
    // Typed alone it is still the visitor's number, and a link printing a number in one case still gives it.
    expect(parseTrackingInput(run)).toMatchObject({ carrier: 'speedpak', source: 'number' });
    expect(parseTrackingInput(`https://shop.example/track/${number}`)).toMatchObject({ trackingNumber: number, carrier: 'speedpak', source: 'link' });
    expect(parseTrackingInput(`https://www.orangeconnex.com/tracking?trackingNumber=${number}`)).toMatchObject({ trackingNumber: number, carrier: 'speedpak', source: 'link' });
    expect(parseTrackingInput('https://shop.example/orders/1z999aa10123456784')).toMatchObject({ carrier: 'ups', source: 'link' });
  });

  it('takes no SpeedPAK number without its thirteen digits, as a link\'s click-tracking token holds', () => {
    // Synthetic tokens in SpeedPAK's length and prefix: 26 capitals, one digit among them, digits scattered through letters.
    for (const token of ['ESABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ESABCDEFGHIJKLM1NOPQRSTUVWXY', 'ESQ8TN2WB5RK9LM3XV7HC4JD6FG1']) {
      expect(detectCarrierMatch(token).carrier, token).not.toBe('speedpak');
      for (const link of [`https://click.example.test/x/ab1-cd2-ef3/AbCdEfG~/Hx7Qa9Rt-${token}-a12Bc`, `https://click.example.test/ls/click?upn=${token}`]) {
        expect(parseTrackingInput(link).carrier, link).not.toBe('speedpak');
      }
    }
    expect(detectCarrierMatch('ES1012345678901AB1234567890C')).toMatchObject({ carrier: 'speedpak', confidence: 'high' });
  });

  it('reads a click redirect that carries its address through that address, never through its own values', () => {
    // Synthetic: a redirect's hash in UPS's shape, beside the address the redirect leads to.
    const hash = '1Z999AA10123456784';
    const shop = encodeURIComponent('https://shop.example/orders');
    for (const link of [
      `https://www.amazon.co.uk/gp/r.html?C=2KQ7W3M9XB4TE&M=urn:rtn:msg:20261207000000&U=${shop}&H=${hash}&ref_=pe_12345_67890`,
      `https://click.example.test/r?u=${shop}&h=${hash}`,
    ]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '', source: 'none' });
      // Set aside, the hash is no number of the email around the link either.
      expect(parseTrackingInput(`Your order has been placed.\n${link}\nThank you.`), link).toMatchObject({ trackingNumber: '', source: 'none' });
    }
    // The address it carries is read as a link of its own, by its carrier's rule.
    const dhl = encodeURIComponent('https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=00340434161094042557');
    expect(parseTrackingInput(`https://click.example.test/r?u=${dhl}&h=${hash}`))
      .toMatchObject({ trackingNumber: '00340434161094042557', carrier: 'dhl', source: 'link' });
    // A link that carries no address still gives the number in its query, and the redirect's path is still read.
    expect(parseTrackingInput(`https://shop.example/track?h=${hash}`)).toMatchObject({ trackingNumber: hash, carrier: 'ups', source: 'link' });
    expect(parseTrackingInput(`https://shop.example/track/${hash}?return=${shop}`)).toMatchObject({ trackingNumber: hash, carrier: 'ups', source: 'link' });
  });

  it("reads an Amazon SES click link through the address its path carries, on SES' host or the sender's own", () => {
    const page = (host: string, address: string) => `https://${host}${encodeURIComponent(address).replace('%3A', ':')}/1/0102018c-0a1b-000000/0a1b2c=345`;
    const intelcom = 'https://intelcom.ca/fr/suivre-un-colis/?tracking-id=TESTA000000001&utm_medium=email';
    const evri = 'https://www.evri.com/track/parcel/TESTA00000000001/details?utm_medium=email';
    for (const [link, trackingNumber, carrier] of [
      [page('notifications.shop.example/CL0/', intelcom), 'TESTA000000001', 'intelcom'],
      [page('0a1b2c.r.eu-west-1.awstrack.me/L0/', evri), 'TESTA00000000001', 'evri-uk'],
      [`https://0a1b2c.r.eu-west-1.awstrack.me/L0/${encodeURIComponent(evri)}/1/x/y=1`, 'TESTA00000000001', 'evri-uk'],
    ] as const) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber, carrier, confidence: 'high', source: 'link' });
      expect(parseTrackingInput(`Your parcel is on its way.\n${link}\nThank you.`), link).toMatchObject({ trackingNumber, carrier });
    }
    expect(parseTrackingInput(page('notifications.shop.example/CL0/', 'https://shop.example/orders'))).toMatchObject({ trackingNumber: '', source: 'none' });
  });

  it('reads the number a redirect names in its own query, beside the shop page it leads to', () => {
    // parcelLab's delivery survey links write the parcel this way; the rest of the address is made up.
    const number = '00340434161094042557';
    const shop = encodeURIComponent('https://shop.example/x');
    for (const link of [`https://acme.parcellab.com/vote-mail/up?courier=dhl-germany&tno=${number}&redirect=${shop}`,
      `https://shop.example/r?tracking_number=${number}&redirect=${shop}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: number, carrier: 'dhl', confidence: 'high', source: 'link' });
    }
    // Only under a number's name, and only a number surely a carrier's: a mailing tool's own ids stand there too.
    for (const link of [`https://click.example.test/r?tracking_id=${number}&redirect=${shop}`, `https://click.example.test/r?h=${number}&redirect=${shop}`,
      `https://click.example.test/r?tno=12345678&redirect=${shop}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '', source: 'none' });
    }
  });

  it('reads the tracking links DPD UK, InPost UK and Yodel print in their emails', () => {
    for (const link of ['https://www.dpd.co.uk/service/tracking?parcel=15509999999999', 'https://www.dpdlocal.co.uk/service/tracking?parcel=15509999999999',
      'https://www.dpd.co.uk/v1/track?parcel=15509999999999']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '15509999999999', carrier: 'dpd-uk', confidence: 'high', source: 'link' });
    }
    expect(parseTrackingInput('https://www.dpd.co.uk/service/tracking?parcel=')).toMatchObject({ trackingNumber: '', source: 'none' });
    for (const link of ['https://www.yodel.co.uk/track/JJD9999999999999999', 'https://www.yodel.co.uk/tracking/JJD9999999999999999',
      'https://www.yodel.co.uk/track?parcel_id=JJD9999999999999999', 'https://inpost.co.uk/tracking/result?parcel_code=JJD9999999999999999']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: 'JJD9999999999999999', carrier: 'inpost', confidence: 'high', source: 'link' });
    }
    for (const link of ['https://inpost.co.uk/tracking/result', 'https://www.yodel.co.uk/tracking/notification-preferences']) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '', source: 'none' });
    }
  });

  it('reads any number on Planzer\'s tracking page, and Quickpac\'s where it is Quickpac\'s shape', () => {
    const page = (number: string) => `https://tracking.app.planzer.ch/delivery/info?deliveryNumber=${number}`;
    // The short one is a made-up shipment number, as Planzer's emails link it.
    for (const [number, carrier] of [['49361725', 'planzer'], ['91346097999999999980', 'planzer'], ['449999999999999980', 'quickpac']]) {
      expect(parseTrackingInput(page(number!)), number).toMatchObject({ trackingNumber: number, carrier, confidence: 'high', source: 'link' });
    }
  });

  it('takes a page\'s name at a link\'s end for no number', () => {
    for (const text of ['https://www.example.com/help/track-your-parcel-2', 'Read more: https://www.example.com/help/track-your-parcel-2', 'tracking faq-12']) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: '', source: 'none' });
    }
  });

  it('reads a number past what its label adds in brackets', () => {
    // A made-up waybill whose check digit is Blue Dart's.
    const number = '83999999996';
    for (const label of ['Tracking Number (AWB)', 'Tracking Number [AWB]', 'Tracking No (Waybill No)', 'Tracking number (consignment number)', 'AWB (Tracking number)']) {
      for (const text of [`${label}: ${number}`, `${label} ${number}`, `${label}\n\n${number}`]) expect(keywordNumberInText(text), text).toBe(number);
    }
    // A carrier's name in the brackets names the number's carrier, as one before the label does.
    for (const text of [`Blue Dart Tracking Number (AWB): ${number}`, `Tracking Number (Blue Dart): ${number}`]) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: number, carrier: 'blue-dart', confidence: 'high' });
    }
    // Any other word there makes it another number's label.
    for (const label of ['Tracking number (order)', 'Tracking number (reference no)', 'Tracking number (optional)']) {
      expect(keywordNumberInText(`${label}: ${number}`), label).toBeUndefined();
    }
  });

  it('is sure of an Asendia number with ASE only in the shape of Asendia\'s own example', () => {
    // Synthetic: a click hash starting ASE, as Amazon's order emails print under a one-letter key.
    const hash = 'ASEQ7K2M9TB4WX8N3PL5RV6YJ2DC';
    expect(detectCarrierMatch(hash)).toMatchObject({ confidence: 'low', candidates: ['asendia'] });
    expect(parseTrackingInput(`https://click.example.test/r?H=${hash}`)).toMatchObject({ trackingNumber: '', source: 'none' });
    expect(parseTrackingInput(`Order confirmed: https://click.example.test/r?H=${hash}`)).toMatchObject({ trackingNumber: '', source: 'none' });
    // Asendia's own link still names Asendia, and ASE with eight digits is still sure.
    expect(parseTrackingInput(`https://track.asendia.com/track/${hash}`)).toMatchObject({ trackingNumber: hash, carrier: 'asendia', source: 'link' });
    expect(detectCarrierMatch('ASE12345678')).toMatchObject({ carrier: 'asendia', confidence: 'high' });
  });

  it('reads the number "package" introduces as it reads one after "parcel"', () => {
    // Synthetic number in the shape of a marketplace's "arrived in your country" notice: three letters, 16 digits.
    const number = 'ABC1234567890123456';
    for (const text of [
      `Your package ${number} has arrived in your country/region.`, `Package ${number}: in your country/region`,
      `Package ${number} is out for delivery`, `Package number: ${number}`, `Package ID: ${number}`, `Package no. ${number}`,
      `Package tracking number: ${number}`, `Track your package ${number}`,
    ]) expect(keywordNumberInText(text), text).toBe(number);
    // A count, a word, a date or a weight after it is no number.
    for (const text of ['Package 1 of 2', 'Package details: 2 items', 'Your package will arrive on 2026-11-25', 'Package weight 2500 g',
      'Package 12 of 30', 'Packages: 3']) {
      expect(keywordNumberInText(text), text).toBeUndefined();
    }
  });

  it('reads the number after a separator printed twice', () => {
    expect(parseTrackingInput('Tracking Number: : 12345678901')).toMatchObject({ trackingNumber: '12345678901', source: 'text', confidence: 'low' });
  });

  it.each([
    'Tracking Number(s):', 'Tracking reference:', 'Shipping number:', 'Consignment number:', 'Consignment No.', 'Track & Trace code:',
    'Sendungsnr.:', 'Sendungs-Nr.', 'Paketscheinnummer:', 'Tracking-Nummer:', 'Tracking-Nr.:', 'Sendungsverfolgungsnummer:', 'Verfolgungsnummer:', 'Paket-Nr.:',
    'Sendungsreferenz:', 'Ihre Sendungsreferenz lautet',
    'Lettera di vettura:', 'Número de expedición:', 'Nº de expedición:', 'Código de seguimento:', 'Número de seguimento:',
    'Track & trace-code:', 'Zendingsnummer:', 'Pakketnummer:', 'Track-en-tracecode:', 'Verzendnummer:',
    'Numer listu przewozowego:', 'Nr listu przewozowego:', 'Numer śledzenia:',
    'Номер відправлення:', 'Номер посилки:', 'Номер для відстеження:', '包裹号', '快递号',
  ])('reads the number an exact label introduces in a message: %s', (label) => {
    // Made-up numbers.
    for (const number of ['1234567899', '12345678901', '01234567890128']) {
      expect(parseTrackingInput(`Hello Ana,\n${label} ${number}\nThank you.`), number).toMatchObject({ trackingNumber: number, source: 'text' });
    }
    expect(keywordNumberInText(`Hello Ana,\n${label} 1234 5678 9012\nThank you.`)).toBe('123456789012');
    for (const other of ['Order number 1234567899', 'for order #1234567899', '+49 228 4333112', '22.12.2026', '2026-12-22', '1234567899 or 9987654321']) {
      expect(keywordNumberInText(`Hello Ana,\n${label} ${other}\nThank you.`), other).toBeUndefined();
    }
  });

  it.each([
    'Track & Trace:', 'Tracking information:', 'Tracking details:', 'Tracking link:', 'Sendungs-ID:', 'Sendungscode:', 'Sendungsverfolgung:',
    'LDV:', 'Numero di tracciabilità:', 'Numer nadania:', 'Śledzenie:', 'Номер накладной:', 'Номер накладної:', 'Номер ТТН:',
  ])('reads only a long run of digits after a label other numbers follow too: %s', (label) => {
    const text = (value: string) => `Hello Ana,\n${label} ${value}\nThank you.`;
    for (const number of ['1234567899', '12345678901', '01234567890128']) expect(keywordNumberInText(text(number)), number).toBe(number);
    for (const other of [
      'Order number 1234567899', '#1234567899', '12345678', 'ABC123', '482913', '1299.00 EUR', '1.299,00 €', '22.12.2026', '2026-12-22',
      '0228 4333112', '02284333112', '0228/4333112', '+49 228 4333112', '00492284333112', '01 23 45 67 89', '1-800-555-0199', '8005550199', '88005550199',
      '1234567899 or 9987654321', 'https://example.com/t/1234567899',
    ]) expect(keywordNumberInText(text(other)), other).toBeUndefined();
    // What follows it is passed over, and a later label still introduces its number.
    expect(keywordNumberInText(`${text('0228 4333112')}\nTracking number: 1234567899`)).toBe('1234567899');
  });

  it('reads a run as long as a postal label\'s under a "Shipping" heading, and no price, day, phone or shorter number', () => {
    // Synthetic, with USPS's check digit.
    const number = '92612938157264903715826484';
    for (const text of [`Shipping: ${number}`, `Shipping: ${number} ( )`, `Shipping\n${number}\n( )`, `Shipping\r\n\r\n${number}`]) {
      expect(keywordNumberMatchInText(text), text).toMatchObject({ trackingNumber: number, confidence: 'low', candidates: expect.arrayContaining(['usps']) });
    }
    for (const text of ['Free', '2-4 business days', '12.99', '2026-12-22', '5551234567', '123456789012', `method ${number}`, `#${number}`]) {
      expect(keywordNumberInText(`Shipping: ${text}`), text).toBeUndefined();
    }
  });

  it('reads after "Identcode" only a number with its check digit, and none after a product\'s or a booking\'s label', () => {
    expect(keywordNumberInText('Hallo,\nIdentcode: 123456789016\nDanke')).toBe('123456789016');
    for (const text of ['Identcode: 123456789017', 'Identcode: 1234567899', 'Barcode: 4006381333931', 'Barcode: 123456789012', 'Localizador: ABC123',
      'Localizador: 1234567899', 'Fecha de expedición: 20261222', 'Rückverfolgungsnummer: 1234567899', 'Kundenreferenz: 1234567899',
      'Auftragsreferenz: 1234567899', 'Referenz: 1234567899', '取快递号 1234567899', 'Shipping: 1234567899',
      'Consignment 1234567899', 'x-tracking-id: 5f3a1b2c4d5e6f7a8b9c0d1e', 'Track & Trace\n1234567899']) {
      expect(keywordNumberInText(`Hallo,\n${text}\nDanke`), text).toBeUndefined();
    }
  });

  it('reads the number a "Tracking code" label introduces, and no parcel\'s or locker\'s code', () => {
    // Evri's public sample in a marketplace's label email, one label to a line with its value on the next.
    const email = 'Item name:\nWool jumper\nPackage size:\nSmall\nTracking code:\nH00RVA0538924343\nShipment deadline:\n30/11/2026'
      + '\nTransaction ID:\n12345678901\nDrop it off at an Evri ParcelShop.';
    expect(parseTrackingInput(email)).toMatchObject({ trackingNumber: 'H00RVA0538924343', source: 'text', candidates: ['evri-uk', 'evri'] });
    // Synthetic numbers.
    for (const text of ['Your tracking code: 12345678901 ships today', 'Tracking-Code: 12345678901, bis bald', 'Track code 12345678901 today',
      'Your Trackingcode is 12345678901.', 'Tracking codes:\n12345678901\nThanks']) expect(keywordNumberInText(text), text).toBe('12345678901');
    for (const text of ['Parcel code: 123456 at the locker', 'Your locker code: 123456', 'Postcode: 12345 and more', 'Tracking code: pending, order 12345678',
      'Tracking coder 12345678901', 'Tracking codes: 12345678901 or 9987654321']) expect(keywordNumberInText(text), text).toBeUndefined();
  });

  it('keeps a label word attached to the number, and takes no word for a number', () => {
    expect(parseTrackingInput('Tracking NO123456789').trackingNumber).toBe('NO123456789');
    expect(parseTrackingInput('tracking notable1234').trackingNumber).toBe('notable1234');
    expect(parseTrackingInput('Tracking number: pending').source).toBe('none');
    expect(parseTrackingInput('Shipment tracking: delayed').source).toBe('none');
  });

  it.each([
    ['Abholcode 123456', '123456'],
    ['Abholcode: 123456', '123456'],
    ['Pickup code 123456', '123456'],
    ['Sendungsnummer 0034 0434 1234 5678', '0034 0434 1234 5678'],
    ['Tracking number: 0034 0434 1234 5678', '0034 0434 1234 5678'],
    ['Tracking-Code: 0034 0434 1234 5678', '0034 0434 1234 5678'],
    ['Nr. 12345678', '12345678'],
    ['N° de suivi 12345678', '12345678'],
    ['N°12345678', '12345678'],
    ['Numéro de suivi : 12345678', '12345678'],
    ['numéro de colis 12345678', '12345678'],
    ['Suivi: 12345678', '12345678'],
    ['Trackingnummer: 12345678', '12345678'],
    ['Nº de seguimiento: 12345678', '12345678'],
    ['número de envío 12345678', '12345678'],
    ['numero di tracciamento 12345678', '12345678'],
    ['n.º de rastreio 12345678', '12345678'],
    ['Numer przesyłki 12345678', '12345678'],
    ['Número de rastreo: 12345678', '12345678'],
    ['Número de guía 12345678', '12345678'],
    ['Guía: 12345678', '12345678'],
    ['WAYBILL 1234567890', '1234567890'],
    ['WAYBILL1234567890', '1234567890'],
    ['Tracking1234567890', '1234567890'],
    ['AWB No. 1234567890', '1234567890'],
  ])('leaves a label word out of a short entry: %s', (input, number) => {
    expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: number, source: 'text' });
  });

  it('leaves the words typed after a number out of it, and reads the carrier they name', () => {
    // Synthetic: twelve digits several carriers' shapes fit, DHL's and BRT's among them.
    const number = '384756102938';
    const alone = parseTrackingInput(number);
    expect(alone).toMatchObject({ trackingNumber: number, source: 'number', carrier: 'unknown' });
    for (const words of ['from DHL', 'with DHL', 'via DHL Paket', 'von DHL', 'bei DHL', 'od DHL', 'van DHL', 'from DHL and on its way', 'von DHL ist unterwegs']) {
      for (const label of ['', 'Tracking number: ', 'Sendungsnummer ', 'Numer przesyłki: ']) {
        expect(parseTrackingInput(`${label}${number} ${words}`), `${label}… ${words}`)
          .toMatchObject({ trackingNumber: number, source: 'text', carrier: 'dhl', confidence: 'high' });
      }
    }
    expect(parseTrackingInput(`Spedizione: ${number} con BRT`)).toMatchObject({ trackingNumber: number, carrier: 'brt', confidence: 'high' });
    for (const words of ['and more', 'on its way', 'is here', 'is on its way', 'for you', 'ist da', 'from the shop', 'has shipped', 'arrives today', 'est en route']) {
      // Without a label, a word of five letters or more makes the entry a message, which names no number a carrier isn't sure of.
      for (const label of [...(/\p{L}{5}/u.test(words) ? [] : ['']), 'Tracking number: ', 'Suivi : ']) {
        expect(parseTrackingInput(`${label}${number} ${words}`), `${label}… ${words}`)
          .toMatchObject({ trackingNumber: number, source: 'text', carrier: 'unknown', candidates: alone.candidates });
      }
    }
    expect(parseTrackingInput(`${number} has shipped`)).toMatchObject({ trackingNumber: '', source: 'none' });
    // A name the number's shape doesn't fit is no part of the number either, and one a carrier surely issues keeps that carrier.
    expect(parseTrackingInput(`Tracking number: ${number} via UPS`)).toMatchObject({ trackingNumber: number, carrier: 'unknown', candidates: alone.candidates });
    expect(parseTrackingInput('1Z999AA10123456784 from DHL')).toMatchObject({ trackingNumber: '1Z999AA10123456784', carrier: 'ups', confidence: 'high' });
    // In a message as in a short entry.
    expect(parseTrackingInput(`Hello,\nyour order has left our warehouse.\nTracking number: ${number} from DHL\nThank you`))
      .toMatchObject({ trackingNumber: number, source: 'text', carrier: 'dhl', confidence: 'high' });
  });

  it('keeps the groups a number is printed in before the words typed after it', () => {
    expect(parseTrackingInput('Tracking number: RR 123 456 785 FR from La Poste')).toMatchObject({ trackingNumber: 'RR 123 456 785 FR', carrier: 'la-poste', confidence: 'high' });
    expect(parseTrackingInput('RR 123 456 785 DE is on its way')).toMatchObject({ trackingNumber: 'RR 123 456 785 DE', confidence: 'high' });
    expect(parseTrackingInput('1Z 999 AA1 01 2345 6784 from UPS')).toMatchObject({ trackingNumber: '1Z 999 AA1 01 2345 6784', carrier: 'ups', confidence: 'high' });
    expect(parseTrackingInput('0034 0434 1234 5678 and more')).toMatchObject({ trackingNumber: '0034 0434 1234 5678', source: 'text' });
    // Letters that close a number are its own: a country's code, a check letter, a word in capitals no word joins to it.
    for (const input of ['RR 123 456 785 FR', '1234 5678 90 AB', '12345678 X', '1234 5678 ABC DEF']) {
      expect(parseTrackingInput(input), input).toMatchObject({ trackingNumber: input, source: 'number' });
    }
  });

  it('leaves out what a copy button says beside the number selected with it', () => {
    for (const input of ['01234567890128Copied!', '01234567890128COPIED', '01234567890128 Copied', '0123 4567 8901 28 Kopiert', '01234567890128 Copy', '01234567890128 kopieren', '01234567890128 复制']) {
      expect(parseTrackingInput(input), input).toMatchObject({ source: 'number', carrier: 'unknown', candidates: parseTrackingInput('01234567890128').candidates });
      expect(parseTrackingInput(input).trackingNumber.replace(/ /g, ''), input).toBe('01234567890128');
    }
    expect(parseTrackingInput('RR123456785DECopied')).toMatchObject({ trackingNumber: 'RR123456785DE', confidence: 'high' });
    // The word alone, or before a number, copies none.
    expect(parseTrackingInput('Copied!')).toMatchObject({ trackingNumber: '', source: 'none' });
  });

  it('reads a number stored with the word its copy button said as the number alone', () => {
    expect(normalizeTrackingNumber('01234567890128COPIED')).toBe('01234567890128');
    expect(normalizeTrackingNumber('rr 123 456 785 de copied')).toBe('RR123456785DE');
    expect(detectCarrierMatch('01234567890128COPIED')).toEqual(detectCarrierMatch('01234567890128'));
    // Too few digits before the word for a number.
    expect(normalizeTrackingNumber('AB123COPIED')).toBe('AB123COPIED');
  });

  it('leaves out a tracking word pasted onto a number only when a carrier confidently claims the rest', () => {
    for (const input of ['SuiviJRT0000000001MM', 'SUIVIJRT0000000001MM', 'Suivi:JRT0000000001MM', 'trackingJRT0000000001MM']) {
      expect(parseTrackingInput(input), input).toMatchObject({ trackingNumber: 'JRT0000000001MM', carrier: 'jrt', confidence: 'high' });
    }
    expect(parseTrackingInput('SUIVIRR123456785FR')).toMatchObject({ trackingNumber: 'RR123456785FR', confidence: 'high' });
    for (const input of ['SuiviJRT0000000001', 'SuiviABC123', 'SuiviColis']) {
      expect(parseTrackingInput(input).confidence, input).not.toBe('high');
      expect(parseTrackingInput(input).trackingNumber, input).not.toMatch(/^JRT/);
    }
  });

  it('leaves out a tracking word pasted after a number only when a carrier confidently claims the rest', () => {
    for (const input of ['YWE00000000000017Tracking', 'YWE00000000000017TRACKING', 'YWE00000000000017-tracking', 'JRT0000000001MMSuivi']) {
      expect(parseTrackingInput(input), input).toMatchObject({ trackingNumber: input.startsWith('YWE') ? 'YWE00000000000017' : 'JRT0000000001MM', confidence: 'high' });
    }
    expect(parseTrackingInput('RR123456785FRTracking')).toMatchObject({ trackingNumber: 'RR123456785FR', confidence: 'high' });
    for (const input of ['JRT0000000001Tracking', 'ABC123Tracking', 'Tracking', 'YWE00000000000018Tracking']) {
      expect(parseTrackingInput(input).confidence, input).not.toBe('high');
    }
  });

  it('reads a waybill named in a message', () => {
    for (const input of ['Your DHL waybill 1234567890 is ready', 'Waybill No. 1234567890 has shipped', 'Tu número de guía es 1234567890']) {
      expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: '1234567890', source: 'text' });
    }
  });

  it('reads no Amazon number from a word before ten digits, and still reads Amazon\'s capitals before them', () => {
    for (const input of ['Su número de seguimiento es 1234567890', 'Tracking No. 1234567890', 'TRACKING NO. 1234567890', 'Your parcel No. 1234567890 has shipped']) {
      expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: '1234567890', carrier: 'unknown', source: 'text' });
    }
    for (const input of ['Track it 1234567890 today', 'Order No. 1234567890']) {
      expect(parseTrackingInput(input).carrier).not.toBe('amazon-logistics');
    }
    for (const [input, number] of [['Tracking ID: DE1234567890', 'DE1234567890'], ['Your parcel: FR 0000-000001', 'FR 0000-000001'],
      ['Your parcel TBA 1234 5678 9012 is on its way', 'TBA 1234 5678 9012']] as const) {
      expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: number, carrier: 'amazon-logistics', source: 'text' });
    }
  });

  it('reads no entry with a word in it whole', () => {
    expect(parseTrackingInput('Suivi colis 12345678')).toMatchObject({ trackingNumber: '12345678', source: 'text' });
    expect(parseTrackingInput('Ihre Bestellung 12345678')).toMatchObject({ trackingNumber: '', source: 'none' });
    expect(parseTrackingInput('1Z 999 AA1 01 2345 6784')).toMatchObject({ carrier: 'ups', source: 'number' });
  });

  it('takes no other number a label names for the tracking number', () => {
    for (const input of ['numéro de commande 12345678', 'número de pedido 12345678', 'suivi 5555666677 ou 7777888899', 'Order number 12345678',
      'Bestellnummer 12345678', 'Commande n° 12345678', 'Telefonnummer 0612345678', 'Customer ID: 12345678']) {
      expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: '', source: 'none' });
    }
  });

  it('keeps a short entry whole when its letters are no label word, or touch the digits', () => {
    // Letters a carrier prints apart from its digits stay on the number.
    for (const input of ['QZX 123456', 'ABCD 1234567', 'LP 00123456789012', '1111 2222 3333 4444', '1Z 999 AA1 01 2345 6784', 'abholcode123456', 'AWB1234567890']) {
      expect(parseTrackingInput(input)).toMatchObject({ trackingNumber: input, source: 'number' });
    }
  });

  it.each(['or', 'oder', 'ou', 'o', 'of', 'lub'])('reads no single number from two numbers joined by "%s"', (word) => {
    expect(parseTrackingInput(`5555666677 ${word} 7777888899`)).toMatchObject({ trackingNumber: '', source: 'none' });
  });

  it('keeps other numeric carriers ambiguous', () => {
    expect(detectCarrierMatch('123456789012345')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch('87979.0061660090')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch('06080000000002').candidates[0]).toBe('dpd');
  });

  it('recognizes the PostLogistics printed reference without claiming every 11-digit number', () => {
    expect(parseTrackingInput('19999980-001')).toMatchObject({
      trackingNumber: '19999980-001', carrier: 'postlogistics', confidence: 'high', source: 'number',
    });
    expect(detectCarrier('19999980001')).not.toBe('postlogistics');
    expect(parseTrackingInput('https://tracking.postlogistics.ch/public/trackandtrace/19999980-001'))
      .toMatchObject({ trackingNumber: '19999980-001', carrier: 'postlogistics', source: 'link' });
    // Its tracking page moved to Swiss Post Cargo's tracker, whose links keep the reference with it.
    for (const host of ['tt', 'apv']) {
      expect(parseTrackingInput(`https://${host}.swisspost-cargo.com/public/trackandtrace/19999980-001`))
        .toMatchObject({ trackingNumber: '19999980-001', carrier: 'postlogistics', source: 'link' });
    }
    expect(formatTrackingNumber('19999980001', 'postlogistics')).toBe('19999980-001');
    expect(formatTrackingNumber('19999980001')).toBe('19999980001');
  });

  it('suggests Swiss Post Cargo for a PL reference, printed or compact, and asks it to confirm', () => {
    // TNT Italy's national waybills and GLS Italy's shipments have the compact shape too, so all are asked.
    for (const number of ['PL-99999981', 'pl99999981']) {
      expect(parseTrackingInput(number)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['swiss-post-cargo', 'gls-it', 'tnt-it'] });
      expect(recognitionAskedCarriers(number)).toEqual(['gls-it', 'tnt-it', 'swiss-post-cargo']);
    }
    for (const number of ['PL-9999998', 'PL-999999819', 'PX-99999981']) {
      expect(detectCarrierMatch(number).candidates).not.toContain('swiss-post-cargo');
    }
  });

  it('reads Swiss Post Cargo links from both tracker hosts, keeping a reference as printed', () => {
    for (const host of ['apv', 'tt']) {
      expect(parseTrackingInput(`https://${host}.swisspost-cargo.com/public/trackandtrace/AB-99999981`))
        .toMatchObject({ trackingNumber: 'AB-99999981', carrier: 'swiss-post-cargo', confidence: 'high', source: 'link' });
    }
  });
});

describe('carrier links limited to some pages of their host', () => {
  // Each page form the rule reads, ending in its number parameter, and another page of the host.
  it.each([
    ['brt', '99000000000002', [
      'https://vas.brt.it/vas/sped_det_new.htm?lang=en&brtCode=',
      'https://vas.brt.it/vas/sped_det_show.htm?brtCode=',
      'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&Nspediz=',
      'https://vas.brt.it/vas/sped_det_show.hsm?referer=sped_numspe_par.htm&ChiSono=',
    ], 'https://vas.brt.it/vas/orm_det_show.htm?brtCode='],
    ['seur', '9900002', [
      'https://www.seur.com/miseur/mis-envios?tracking=',
      'https://www.seur.com/miseur/mis-envios/detalle?tracking=',
      'https://seur.com/en/miseur/mis-envios?tracking=',
    ], 'https://www.seur.com/envio-online/?tracking='],
    ['tipsa', '0990010990010000000017', [
      'https://www.tip-sa.com/cliente/datos_env.php?id=',
      'https://aplicaciones.tip-sa.com/cliente/datos.php?id=',
      'https://www.tip-sa.com/cliente/datos_prestashop.php?id=',
    ], 'https://www.tip-sa.com/contacto.php?id='],
    ['nacex', '9900/99000002', [
      'https://www.nacex.es/seguimientoFormularioExterno.do?intcli=',
      'https://nacex.es/seguimientoFormularioExterno.do;jsessionid=TEST?intcli=',
    ], 'https://www.nacex.es/irCerca.do?intcli='],
    ['estafeta', '9000000001', [
      'https://cs.estafeta.com/es/Tracking/searchByGet?isShipmentDetail=True&wayBill=',
      'https://cs.estafeta.com/en/Tracking/searchByGet/?wayBill=',
    ], 'https://cs.estafeta.com/es/Tracking/GetTrackingItemHistory?wayBill='],
    ['the-courier-guy', 'TESTA1', [
      'https://portal.thecourierguy.co.za/track?ref=',
      'https://track.thecourierguy.co.za/?ref=',
      'https://track.thecourierguy.co.za/track/?ref=',
    ], 'https://portal.thecourierguy.co.za/request-invoice?ref='],
    ['ppl', '29000000001', [
      'https://www.ppl.cz/?form=track-and-trace&shipmentId=',
      'https://www.ppl.cz/vyhledat-zasilku?shipmentId=',
      'https://www.ppl.cz/en/track-a-shipment?shipmentId=',
    ], 'https://www.ppl.cz/zasilky?shipmentId='],
    ['fukuyama', '12345678901', [
      'https://corp.fukutsu.co.jp/online/tracking_no_hunt/',
      'https://seikyu.fukuyama-tsuun.com/corp/tracking_no_hunt/',
      'https://corp.fukutsu.co.jp/corp/recieve/tracking_no_hunt/',
      'https://corp.fukutsu.co.jp/situation/tracking_no_hunt/',
    ], 'https://seikyu.fukuyama-tsuun.com/corp/'],
  ])('%s', (carrier, number, pages, other) => {
    // A reference detection alone does not recognize shows that the rule read it.
    for (const page of pages) {
      for (const reference of [number, 'TESTA1']) {
        expect(parseTrackingInput(`${page}${reference}`)).toMatchObject({
          trackingNumber: reference, carrier, confidence: 'high', source: 'link',
        });
      }
    }
    const { pathname, search } = new URL(`${other}TESTA1`);
    expect(parseTrackingInput(`${other}TESTA1`)).toEqual(parseTrackingInput(`https://example.test${pathname}${search}`));
    expect(parseTrackingInput(`${other}TESTA1`).carrier).not.toBe(carrier);
  });

  it('reads DHL Express waybills on its tracking page, and leaves DHL Paket its own numbers there', () => {
    const page = 'https://www.logistics.dhl/it-it/home/tracking/tracking-express.html?submit=1&tracking-id=';
    expect(parseTrackingInput(`${page}1234567891`)).toMatchObject({
      trackingNumber: '1234567891', carrier: 'dhl-express', confidence: 'high', source: 'link',
    });
    expect(parseTrackingInput(`${page}CX123456785DE`)).toMatchObject({
      trackingNumber: 'CX123456785DE', carrier: 'dhl', confidence: 'high', source: 'link',
    });
    const other = 'https://www.logistics.dhl/it-it/home/tracking.html?tracking-id=1234567891';
    expect(parseTrackingInput(other)).toEqual(parseTrackingInput('https://example.test/it-it/home/tracking.html?tracking-id=1234567891'));
  });

  it('reads TNT consignments on tnt.com tracking pages, and leaves other numbers there to detection', () => {
    for (const page of [
      'https://www.tnt.com/express/it_it/site/shipping-tools/tracking.html?searchType=con&cons=',
      'https://www.tnt.com/express/en_gb/site/shipping-tools/tracking.html?respCountry=gb&respLang=en&searchType=CON&cons=',
      'https://www.tnt.com/express/es_es/site/herramientas-envio/seguimiento.html?searchType=CON&cons=',
      'https://www.tnt.com/express/fr_fr/site/outils-expedition/suivi.html?searchType=con&cons=',
      'https://www.tnt.com/express/it_ch/site/strumenti-spedizione/tracking.html?searchType=con&cons=',
      'https://www.tnt.com/express/es_es/site/herramientas-envio/seguimiento.html?cons=',
    ]) {
      // tnt.com completes an eight-digit serial with its check digit, as the adapter does.
      for (const number of ['123456785', 'GE123456785WW', '12345678']) {
        expect(parseTrackingInput(`${page}${number}`)).toMatchObject({ trackingNumber: number, carrier: 'tnt', confidence: 'high', source: 'link' });
      }
      expect(parseTrackingInput(`${page}123456789`).carrier).not.toBe('tnt');
      expect(parseTrackingInput(`${page}1234567`).carrier).not.toBe('tnt');
    }
    // The page's share link.
    expect(parseTrackingInput('https://www.tnt.com/track?cons=12345678&searchType=CON&source=share'))
      .toMatchObject({ trackingNumber: '12345678', carrier: 'tnt', confidence: 'high', source: 'link' });
    // A search by the sender's reference holds no consignment number.
    for (const number of ['12345678', '123456785']) {
      expect(parseTrackingInput(`https://www.tnt.com/express/es_es/site/herramientas-envio/seguimiento.html?searchType=REF&cons=${number}`).carrier).not.toBe('tnt');
      expect(parseTrackingInput(`https://www.tnt.com/track?cons=${number}&searchType=ref`).carrier).not.toBe('tnt');
    }
  });

  it('reads the Freightways networks’ receiver and ITNG links, keeping a customer printed label’s consignment number', () => {
    for (const [carrier, domain, code] of [
      ['nz-couriers', 'nzcouriers.co.nz', 'nzc'],
      ['post-haste', 'posthaste.co.nz', 'phl'],
      ['castle-parcels', 'castleparcels.co.nz', 'cpl'],
      ['now-couriers', 'nowcouriers.co.nz', 'now'],
    ] as const) {
      const read = (url: string, trackingNumber: string) => expect(parseTrackingInput(url), url)
        .toMatchObject({ trackingNumber, carrier, confidence: 'high', source: 'link' });
      read(`https://receiver.${domain}/?consignmentid=CU..ZZZ047193.Z.0000000.1`, 'ZZZ047193');
      read(`https://receiver.${domain}/?consignmentId=CU..ZZZZ0471935.Z.ZZZZZZ0.1`, 'ZZZZ0471935');
      read(`https://receiver.${domain}/?track=ZZ%2004719352`, 'ZZ 04719352');
      read(`https://receiver.${domain}/?Key_Type=Charge&label_number=04719352`, '04719352');
      read(`https://tools.${domain}/${code}/servlet/ITNG_TAndTServlet?page=1&VCCA=Enabled&Key_Type=CustomerLabel`
        + '&customer_number=0000000&consignment_id=ZZZ047193', 'ZZZ047193');
      // A ticket's or charge label's composite names no number a tracker reads.
      expect(parseTrackingInput(`https://receiver.${domain}/?track=FW.TK..ZZ.04719352`).carrier).not.toBe(carrier);
    }
  });
});

describe('links on a host several carriers share', () => {
  // Made-up numbers no rule claims; the last value is the same page with another firm's code or another kind of number.
  it.each([
    ['gdjida56', 'TESTA00001', 'https://www.1008656.com/index.aspx?id=85253&keyword=TESTA00001', 'https://www.1008656.com/index.aspx?id=85254&keyword=TESTA00001'],
    ['mygo-international', 'TESTA00001', 'https://mms.intelink.net.cn/oms/#/logisticsTracking?companyId=10652&nos=TESTA00001', 'https://mms.intelink.net.cn/oms/#/logisticsTracking?companyId=1065&nos=TESTA00001'],
    ['chenhang-international', 'TESTA00001', 'https://www.i-oms.cn/#/ImplantOrdertracking?to=one&serialNumber=TESTA00001&options=0&companyNo=CHYT', 'https://www.i-oms.cn/#/ImplantOrdertracking?to=one&serialNumber=TESTA00001&options=0&companyNo=TEST'],
    ['esbjerg-gods', 'TESTA00001', 'https://t.alicetms.dk/#/Esbjerg-gods/TrackAndTrace/TESTA00001', 'https://t.alicetms.dk/#/test/TrackAndTrace/TESTA00001'],
    ['veoy', 'TESTA00001', 'https://login.smartsys.no/smartTrackAndTrace/PublicTrackAndTrace?TenantGUID=ad936210-03b6-4ca7-9776-a491c03d4ba6&SearchFor=TESTA00001', 'https://login.smartsys.no/smartTrackAndTrace/PublicTrackAndTrace?TenantGUID=00000000-0000-0000-0000-000000000000&SearchFor=TESTA00001'],
    ['yusuda', 'XM9TEST000001', 'http://134.175.243.207:8082/trackIndex.htm?documentCode=XM9TEST000001', 'http://134.175.243.207:8082/trackIndex.htm?documentCode=TESTA00001'],
    ['allegro-one', 'ALE000000000001', 'https://allegro.pl/allegrodelivery/sledzenie-paczki?numer=ALE000000000001', 'https://allegro.pl/allegrodelivery/sledzenie-paczki?numer=TESTA00001'],
    ['maritime-ontario', 'F0000001', 'https://www.m-o.com/track/?t=F0000001', 'https://www.m-o.com/track/?t=TESTA00001'],
  ])('names %s from its own alone', (carrier, trackingNumber, own, other) => {
    expect(parseTrackingInput(own)).toMatchObject({ trackingNumber, carrier, confidence: 'high', source: 'link' });
    expect(parseTrackingInput(other).carrier).not.toBe(carrier);
  });
});

describe('tracking pages that name a number their own way', () => {
  it.each([
    // The receipt's city letters are Cyrillic, and the tracker finds it by its digits.
    ['kit-tk', '0000000001', 'https://tk-kit.ru/?tracking=%D0%90%D0%91%D0%92%D0%93%D0%94%D0%950000000001'],
    ['nord-wheel', '00000001', 'https://nordw.ru/tracking/?n=%D0%9D%D0%A400000001'],
    ['jlog', 'TESTABCDE', 'https://jlog.co.za/tracking/TESTABCDE'],
    ['avianca-cargo', '134-00000001', 'https://cargoapps.aviancacargo.com/#/e-tracking/details/134-00000001'],
    ['swiss-worldcargo', '72400000001', 'https://offerandorder.swissworldcargo.com/app/offerandorder/#/shipments/list?type=D&values=72400000001'],
    ['crane-worldwide', 'TESTA00001', 'https://cview.craneww.com/track/TESTA00001'],
    ['ziegler', '00000000001TESTABCD', 'https://www.tzg-infocenter.com/easytrack/?nttd=00000000001TESTABCD'],
    ['haypost', 'TESTA00001', 'https://www.haypost.am/en/track-trace#TESTA00001'],
    ['dpd-fr', '00000000000001', 'https://my.dpd.fr/00000000000001'],
    ['hermes-de', '00000000000001', 'https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation/?wt_mc=x#00000000000001/paketshop'],
    ['evri-uk', 'TESTA00000000001', 'https://www.evri.com/track/parcel/TESTA00000000001/details/diversions/accessibility?utm_medium=email'],
    ['evri-uk', 'TESTA00000000001', 'https://www.evri.com/contact-us?barcode=TESTA00000000001'],
    ['intelcom', 'TESTA000000001', 'https://dragonflyinternational.com/en-ca/track-your-parcel/?tracking-id=TESTA000000001'],
    ['inpost', '000000000000000000000001', 'https://inpost.pl/kontakt?parcelNumber=000000000000000000000001&chat=open'],
    ['inpost', 'TESTA00000000001', 'https://www.inpost.co.uk/tracking/result/?trackingNumber=TESTA00000000001'],
    ['inpost', 'TESTA00000000001', 'https://manage.inpost.co.uk/inpost-pm-web/TESTA00000000001'],
    ['chronopost', 'TESTA00000001', 'https://www.chronopost.fr/fclV2/authentification.html?numLt=TESTA00000001&profil=DEST'],
    ['canada-post', '0000000000000001', 'https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=0000000000000001'],
    ['canada-post', '0000000000000001', 'https://www.canadapost-postescanada.ca/track-reperage/fr#/chercher?rechercher=0000000000000001'],
    ['fedex', '000000000001', 'https://www.fedex.com/fedextrack?t=000000000001&l=en_US'],
    ['dpd-uk', '0000000001', 'https://www.dpdlocal.co.uk/apps/tracking/?reference=0000000001'],
  ])('%s', (carrier, trackingNumber, link) => {
    expect(parseTrackingInput(link)).toMatchObject({ trackingNumber, carrier, confidence: 'high', source: 'link' });
  });

  it("leaves swftbox's token of twelve characters, which opens the recipient's delivery, out", () => {
    expect(parseTrackingInput('https://t2.swftbox.com/TESTA00001').carrier).toBe('swftbox');
    expect(parseTrackingInput('https://t2.swftbox.com/TESTA0000001').carrier).toBe('unknown');
  });
});

describe('delivering partners\' links', () => {
  it.each([
    ['bpost', 'https://track.bpost.cloud/etr/light/performSearch.do?searchByItemCode=true&itemCodes='],
    ['bpost', 'https://track.bpost.be/btr/web/#/search?postalCode=1000&lang=en&itemCode='],
    ['austrian-post', 'https://www.post.at/sv/sendungsdetails?snr='],
    ['poste-italiane', 'https://www.sda.it/wps/portal/Servizi_online/dettaglio-spedizione?locale=it&tracing.letteraVettura='],
  ])('%s %s', (carrier, page) => {
    expect(parseTrackingInput(`${page}TESTA1`)).toMatchObject({ trackingNumber: 'TESTA1', carrier, confidence: 'high', source: 'link' });
  });
});

describe('checksum rejections', () => {
  it('names the rule whose failed checksum kept its carrier out of the suggestions', () => {
    const waybill = { carrier: 'dhl-express', rule: 'dhl-express-waybill', checksum: 'dhl-express' };
    expect(checksumRejections('1234567890')).toEqual([{ carrier: 'aramex', rule: 'aramex-2', checksum: 'mod7' },
      { carrier: 'acs-courier', rule: 'acs-courier-1', checksum: 'mod7' },
      { carrier: 'blue-express', rule: 'blue-express-1', checksum: 'mod7' }, waybill,
      { carrier: 'fukuyama', rule: 'fukuyama-1', checksum: 'mod7' },
      { carrier: 'geniki-taxydromiki', rule: 'geniki-taxydromiki-1', checksum: 'mod7' }]);
    // ACS and Geniki Taxydromiki print ten plain digits.
    expect(checksumRejections('1 234 567-890')).toEqual([{ carrier: 'aramex', rule: 'aramex-2', checksum: 'mod7' },
      { carrier: 'blue-express', rule: 'blue-express-1', checksum: 'mod7' }, waybill,
      { carrier: 'fukuyama', rule: 'fukuyama-1', checksum: 'mod7' }]);
    expect(checksumRejections('1234567891')).toEqual([]);
    expect(checksumRejections('RA999999989CH')).toContainEqual({ carrier: 'swiss-post', rule: 'swiss-post-1', checksum: 's10' });
    expect(checksumRejections('RA999999987CH')).toEqual([]);
    expect(checksumRejections('')).toEqual([]);
  });

  it('reads twelve digits first by DHL under 17 and 35 and by GLS Germany under 46, unless only FedEx\'s check digit passes', () => {
    // Made-up numbers that pass FedEx's check digit too.
    for (const [number, carrier] of [['179899999910', 'dhl'], ['359899999409', 'dhl'], ['469899999847', 'gls-de']] as const) {
      const match = detectCarrierMatch(number);
      expect(match, number).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: [carrier] });
      expect(match.candidates.slice(0, 2), number).toEqual([carrier, 'fedex']);
    }
    // One that fails GLS's, and a DHL number under another opening.
    expect(detectCarrierMatch('469899999994').candidates).not.toContain('gls-de');
    expect(detectCarrierMatch('469899999994').preferred).toEqual(['fedex']);
    expect(detectCarrierMatch('349899999739').preferred).toEqual(['fedex']);
  });

  it('judges each number on its own check digit', () => {
    // The same 12 digits fail Yamato's mod 7 with one last digit and FedEx's check with the next.
    expect(checksumRejections('123456789012').map(({ rule }) => rule)).toContain('yamato-1');
    expect(checksumRejections('123456789012').map(({ carrier }) => carrier)).not.toContain('fedex');
    expect(checksumRejections('123456789013').map(({ rule }) => rule)).toContain('fedex-1');
    expect(checksumRejections('123456789013').map(({ carrier }) => carrier)).not.toContain('yamato');
    for (const number of ['1234567890', '123456789012', '123456789013', '123456789012345']) {
      const { candidates } = detectCarrierMatch(number);
      expect(checksumRejections(number).filter(({ carrier }) => candidates.includes(carrier))).toEqual([]);
    }
  });

  it('leaves out a carrier that another of its rules still suggests', () => {
    // A failed UPS check keeps UPS among the suggestions through its shape-only rule.
    expect(detectCarrierMatch('1Z999AA10123456785').candidates).toEqual(['ups']);
    expect(checksumRejections('1Z999AA10123456785')).toEqual([]);
  });

  it('leaves out a low-confidence rule that a high-confidence match would hide even if it passed', () => {
    expect(checksumRejections('123456789012345')).toContainEqual({ carrier: 'dpd', rule: 'dpd-3', checksum: 'dpd' });
    // DPD France's 250 range selects DPD France, which hides DPD's suggestion whatever its check says.
    expect(isValidDpdParcelNumber('250123456789010')).toBe(false);
    expect(detectCarrierMatch('250123456789010')).toMatchObject({ carrier: 'dpd-fr', confidence: 'high' });
    expect(checksumRejections('250123456789010')).toEqual([]);
  });

  it('lists every failed check, including those another carrier\'s match hides', () => {
    // For the callers whose carrier's adapter applies the check itself.
    expect(checksumFailures('250123456789010')).toContainEqual({ carrier: 'dpd', rule: 'dpd-3', checksum: 'dpd' });
    expect(checksumFailures('1 234 567-890')).toEqual(checksumRejections('1 234 567-890'));
    expect(checksumFailures('1234567891')).toEqual([]);
    expect(checksumFailures('')).toEqual([]);
    for (const number of ['1234567890', '123456789012', '123456789013', '123456789012345', '250123456789010', 'RA999999989CH']) {
      expect(checksumFailures(number)).toEqual(expect.arrayContaining(checksumRejections(number)));
    }
  });

  it('has one id for each catalog rule', () => {
    for (const [carrier, definition] of Object.entries(CARRIER_DEFINITIONS)) {
      expect(DETECTION_RULE_IDS[carrier as keyof typeof DETECTION_RULE_IDS]).toHaveLength(definition.detectionRules.length);
    }
  });
});

it('keeps a Swiss Post barcode grouped in two nine-digit blocks', () => {
  const grouped = '99' + '0'.repeat(7) + ' ' + '1'.repeat(9);
  expect(parseTrackingInput('https://www.post.ch/swisspost-tracking?formattedParcelCodes=' + encodeURIComponent(grouped)).trackingNumber).toBe(grouped);
});
