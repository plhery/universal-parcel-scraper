/**
 * The link the library gives for a parcel, pasted back, names that parcel.
 *
 * What it is: a sweep of every carrier's own tracking link over the sample numbers its rules claim.
 * What it is not: no request to the page behind a link (testing/trackingLinks.live.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { CARRIER_IDS } from '../../generated/catalog.js';
import { carrierInfo } from '../catalog/index.js';
import { carrierTrackingNumber, detectCarrierMatch, normalizeTrackingNumber, parseTrackingInput } from '../detection/index.js';
import { loadNumberCorpus } from './corpus.js';

// Palletways' links are not read back, as its README says.
const NOT_READ_BACK = new Set(['palletways']);

describe("a carrier's own tracking link", () => {
  it('reads back as the number it was made for', () => {
    const lost = new Set<string>();
    for (const record of loadNumberCorpus()) {
      const id = CARRIER_IDS.find((carrier) => carrier === record.carrier);
      if (!id || NOT_READ_BACK.has(id) || (record.role !== 'shipment' && record.role !== 'full_barcode')) continue;
      const number = normalizeTrackingNumber(record.number);
      if (!detectCarrierMatch(number).candidates.includes(id)) continue;
      const link = carrierInfo(id).trackingUrl?.(number);
      if (!link?.includes(number)) continue;
      // A link can write its number out, as Ecoscooting's puts "CN" before it, or hold a shipment id with the parcel's number inside, as DPD's.
      const read = normalizeTrackingNumber(parseTrackingInput(link).trackingNumber);
      if (!read.includes(number) && carrierTrackingNumber(id, read) !== carrierTrackingNumber(id, number)) lost.add(`${id} ${link}`);
    }
    expect([...lost]).toEqual([]);
  });
});
