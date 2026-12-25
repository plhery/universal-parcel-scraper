import { describe, expect, it } from 'vitest';
import { fedexTrackedNumber, isFedExGroundEconomyLabel } from './fedex.js';

describe('FedEx label barcodes', () => {
  it('reads a Ground Economy number out of its USPS barcode', () => {
    expect(fedexTrackedNumber('9261 2999 9999 9999 9999 98')).toBe('61299999999999999998');
    expect(isFedExGroundEconomyLabel('9261299999999999999997')).toBe(false);
    expect(fedexTrackedNumber('9261299999999999999997')).toBeNull();
    expect(fedexTrackedNumber('9205599999999999999991')).toBeNull();
  });
});
