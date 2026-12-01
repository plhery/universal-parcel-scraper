import { describe, expect, it } from 'vitest';
import { AUTOMATIC_CARRIER_IDS, carrierAdapter } from './index.js';
import { FREIGHT_SCACS, freightCarrierOfScac } from './scac.js';

describe('freight carriers by SCAC', () => {
  it('names only carriers tracked by their own adapter', () => {
    for (const scac of FREIGHT_SCACS) {
      const carrier = freightCarrierOfScac(scac)!;
      expect(AUTOMATIC_CARRIER_IDS.has(carrier), scac).toBe(true);
      expect(carrierAdapter(carrier), scac).not.toBe('universal');
    }
  });

  it('reads a SCAC in any case and with spaces, and knows no other code', () => {
    expect(freightCarrierOfScac(' odfl ')).toBe('old-dominion');
    expect(freightCarrierOfScac('GLTR')).toBeNull();
    expect(freightCarrierOfScac('constructor')).toBeNull();
  });
});
