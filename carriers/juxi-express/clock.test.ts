import { describe, expect, it } from 'vitest';
import { juxiExpressAbroadZone } from './clock.js';

describe('juxiExpressAbroadZone', () => {
  it("keeps Juxi's hand-over to the delivering carrier on its own clock, as its customs rows before it", () => {
    for (const wording of ['Customs released', 'Handed over to last-mile carrier']) {
      expect(juxiExpressAbroadZone('US', wording, 'US'), wording).toBeUndefined();
      expect(juxiExpressAbroadZone('', wording, 'PL'), wording).toBeUndefined();
    }
    expect(juxiExpressAbroadZone('US', 'In Transit to Next Facility', 'US')).toBeNull();
  });

  it("reads the delivering carrier's rows without a place on the destination's clock", () => {
    for (const wording of ['Out for Delivery', 'Delivered', 'The package is in transit',
      'Shipment arrived to sorting centre / Shipment in the sorting centre']) {
      expect(juxiExpressAbroadZone('', wording, 'AT'), wording).toBe('Europe/Vienna');
      expect(juxiExpressAbroadZone('', wording, 'US'), wording).toBeNull();
      expect(juxiExpressAbroadZone('', wording, null), wording).toBeUndefined();
      expect(juxiExpressAbroadZone('', wording, 'HK'), wording).toBeUndefined();
    }
    expect(juxiExpressAbroadZone('', 'Warehouse scanned & bagged', 'AT')).toBeUndefined();
  });

  it("reads a round and a delivery at a place the gazetteer does not find on the destination's clock", () => {
    expect(juxiExpressAbroadZone('Sampleqwick Sampleqwick', 'Out for Delivery', 'AT')).toBe('Europe/Vienna');
    // Australia keeps several clocks: the wall clock stays.
    expect(juxiExpressAbroadZone('Sampleqwick Sampleqwick', 'Delivered', 'AU')).toBeNull();
    expect(juxiExpressAbroadZone('Sampleqwick Sampleqwick', 'Parcel received', 'AT')).toBeUndefined();
    expect(juxiExpressAbroadZone('NJ, US', 'Delivered', 'US')).toBeUndefined();
    expect(juxiExpressAbroadZone('Sampleqwick, ZZ 99999', 'Delivered', 'US')).toBeUndefined();
  });
});
