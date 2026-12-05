import type { SameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';

/**
 * The myDPD guest API's verified and postcode-free replies reword the same scans at the same
 * instants: without the postcode a scan is its state's name (`PARCEL_HANDED`, `IN_TRANSIT`) without
 * a place, verified it is the depot's scan code and place. A universal provider can also have
 * stored those scans while DPD was unavailable. DPD Netherlands and DPD Belgium read the same API.
 */
export const guestApiIdentityPolicy = (sourceCarrierId: string): SameInstantIdentityPolicy => ({
  sourceCarrierId, storedSources: [sourceCarrierId, 'unknown'], requireProviderCode: false,
});

export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = guestApiIdentityPolicy('dpd');
