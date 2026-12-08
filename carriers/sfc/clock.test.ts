import { describe, expect, it } from 'vitest';
import { sfcAbroadZone } from './clock.js';

describe("SFC's destination clock", () => {
  it("leaves SFC's own rows in China to Beijing's clock", () => {
    expect(sfcAbroadZone('China.Shenzhen', 'SFC driver pick-up', 'MX')).toBeUndefined();
    expect(sfcAbroadZone('Dongguan', 'Processing at facility', 'DE')).toBeUndefined();
    expect(sfcAbroadZone('', 'Delivery notice(Sample courier)', 'DE')).toBeUndefined();
    expect(sfcAbroadZone('', 'Estimated Time of International Flight Departure', 'DE')).toBeUndefined();
    expect(sfcAbroadZone('', 'Last mile courier=>Sample. Tracking No.: 0000000000', 'DE')).toBeUndefined();
    expect(sfcAbroadZone('', 'In transit to the international airport to abroad', 'DE')).toBeUndefined();
  });

  it("dates the destination's rows on its one clock, and keeps their wall clock in a country of several", () => {
    expect(sfcAbroadZone('', 'Start import Customs clearance', 'DE')).toBe('Europe/Berlin');
    expect(sfcAbroadZone('SMP-Sampletown.SMP', 'Item out for delivery(El mensajero va a entregar)', 'PE')).toBe('America/Lima');
    expect(sfcAbroadZone('SMP-Sampletown.SMP', 'Item out for delivery', 'MX')).toBeNull();
    expect(sfcAbroadZone('Germany.Sampletown', 'In transit', null)).toBe('Europe/Berlin');
    expect(sfcAbroadZone('SMP-Sampletown.SMP', 'In transit', null)).toBeNull();
  });

  it('keeps the wall clock of a row with no place that its map does not list', () => {
    expect(sfcAbroadZone('', 'Arrived at airport', 'DE')).toBeNull();
  });
});
