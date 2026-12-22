import { DETECTION_RULE_IDS } from '#catalog';
import { describe, expect, it } from 'vitest';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { recognitionAskedCarriers } from '../catalog/recognition.js';
import { detectCarrierMatch, keywordNumberMatchInText, namedOnlyCarriers, parseTrackingInput } from './index.js';

// Synthetic codes in Airmee's six letters and digits and trans-o-flex's ten-digit references.
const AIRMEE = '123AB4';
const TRANS_O_FLEX = '1234567899';

describe('shapes valid only beside the carrier name', () => {
  it('keeps them apart from the rules detection reads', () => {
    expect(CARRIER_DEFINITIONS.airmee.namedOnlyRules).toEqual([{ pattern: '^(?=[A-Z]*\\d)[A-Z0-9]{6}$', confidence: 'low' }]);
    expect(CARRIER_DEFINITIONS.airmee.detectionRules.map((rule) => rule.pattern)).toEqual(['^AM\\d{9}$']);
    expect(DETECTION_RULE_IDS.airmee).toEqual(['airmee-1']);
    expect(CARRIER_DEFINITIONS['trans-o-flex'].detectionRules.map((rule) => rule.pattern)).toEqual(['^\\d{17}49\\d{5}$']);
    expect(DETECTION_RULE_IDS['trans-o-flex']).toEqual(['trans-o-flex-barcode']);
    for (const [code, carrier] of [[AIRMEE, 'airmee'], [TRANS_O_FLEX, 'trans-o-flex']] as const) {
      expect(detectCarrierMatch(code).candidates).not.toContain(carrier);
      expect(recognitionAskedCarriers(code)).not.toContain(carrier);
      expect(namedOnlyCarriers(code, [carrier])).toEqual([carrier]);
    }
    expect(namedOnlyCarriers('ABCDEF', ['airmee'])).toEqual([]);
    expect(namedOnlyCarriers('123AB45', ['airmee'])).toEqual([]);
    expect(namedOnlyCarriers(AIRMEE, ['trans-o-flex', 'dhl'])).toEqual([]);
  });

  it("reads Airmee's short code where the label names Airmee", () => {
    for (const text of [
      `Your order is on the way.\nAirmee tracking number: ${AIRMEE}\nThank you for shopping with Example Shop.`,
      `Tracking number Airmee: ${AIRMEE}`,
    ]) {
      expect(parseTrackingInput(text)).toMatchObject({ trackingNumber: AIRMEE, carrier: 'airmee', confidence: 'high', source: 'text' });
    }
    // The shape is read on the normalized code; the text keeps the case it was printed in.
    expect(parseTrackingInput(`Airmee tracking number: ${AIRMEE.toLowerCase()}`)).toMatchObject({ carrier: 'airmee', confidence: 'high' });
  });

  it("reads trans-o-flex's ten-digit reference where the text names trans-o-flex", () => {
    for (const text of [
      `Ihre Sendung ist unterwegs.\ntrans-o-flex Sendungsnummer: ${TRANS_O_FLEX}`,
      `trans-o-flex: ${TRANS_O_FLEX}`,
    ]) {
      expect(parseTrackingInput(text)).toMatchObject({ trackingNumber: TRANS_O_FLEX, carrier: 'trans-o-flex', confidence: 'high', source: 'text' });
    }
  });

  it("reads Intelcom's five letters and fifteen digits where Intelcom is named", () => {
    const code = 'ABCDE999999999999999';
    for (const text of [`Intelcom tracking number: ${code}`, `# de suivi Intelcom : ${code}`]) {
      expect(parseTrackingInput(text), text).toMatchObject({ trackingNumber: code, carrier: 'intelcom', confidence: 'high', source: 'text' });
    }
    expect(parseTrackingInput(`https://intelcom.ca/fr/suivre-mon-colis/?tracking-id=${code}`)).toMatchObject({ trackingNumber: code, carrier: 'intelcom', source: 'link' });
    expect(parseTrackingInput(code)).toMatchObject({ carrier: 'unknown', confidence: 'none' });
    // The one family its tracker is known to answer is suggested on its own.
    expect(detectCarrierMatch('BAINA999999999999999')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['intelcom'] });
  });

  it('leaves the same code unnamed where no carrier, or another carrier, is named', () => {
    for (const text of [AIRMEE, `Tracking number: ${AIRMEE}`, `Your order ${AIRMEE} is on the way.`]) {
      const read = parseTrackingInput(text);
      expect(read).toMatchObject({ carrier: 'unknown', confidence: 'none' });
      expect(read.candidates).not.toContain('airmee');
    }
    expect(keywordNumberMatchInText(`DHL tracking number: ${AIRMEE}`)).toMatchObject({ carrier: 'unknown', confidence: 'none' });
    for (const text of [TRANS_O_FLEX, `Sendungsnummer: ${TRANS_O_FLEX}`, `DPD Sendungsnummer: ${TRANS_O_FLEX}`]) {
      const read = parseTrackingInput(text);
      expect(read.carrier).not.toBe('trans-o-flex');
      expect(read.candidates).not.toContain('trans-o-flex');
    }
  });

  it("reads trans-o-flex's link for a reference with the postcode, and keeps the link", () => {
    const page = 'https://www.trans-o-flex.com/sendungsverfolgung/tracking';
    for (const link of [`${page}?ref=${TRANS_O_FLEX}&zip=12345&streetno=1`, `${page}?ref=${TRANS_O_FLEX}&type=ref&zip=12345&streetno=1a`]) {
      expect(parseTrackingInput(link)).toMatchObject({
        trackingNumber: TRANS_O_FLEX, carrier: 'trans-o-flex', confidence: 'high', source: 'link', trackingUrl: link,
      });
    }
    // The page asks a reference's postcode, and a barcode's link names another number.
    for (const link of [`${page}?ref=${TRANS_O_FLEX}`, `${page}?ref=${TRANS_O_FLEX}&type=barcode&zip=12345`]) {
      expect(parseTrackingInput(link).carrier).not.toBe('trans-o-flex');
    }
  });
});
