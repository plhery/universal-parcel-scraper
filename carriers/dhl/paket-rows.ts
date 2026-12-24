/**
 * DHL Paket's rows in its English, as a Chinese line relays a German parcel's history: its advice of
 * the parcel's data, its record of the parcel on its way to it, the recipient's choice of a
 * Packstation or another place, its first scan in Germany and its transport to the delivery base. Their wall clocks
 * are DHL Paket's, Germany's, before the hand-over too: read so, they fall on DHL's own rows of the
 * same steps.
 */
export const DHL_PAKET_ROW = /^The (?:instruction data for this shipment have been provided by the sender to DHL electronically|shipment is in transit to DHL|recipient has selected a Packstation as the new delivery address|shipment has been processed in the parcel center of origin|shipment arrived in the region of recipient and will be transported to the delivery base in the next step)\.?$|^A preferred location was designated as a reception option for this shipment\.?$/;
export const DHL_PAKET_ZONE = 'Europe/Berlin';

/**
 * The place a line copies with one of DHL Paket's rows. DHL records the parcel on its way to it with Germany alone as the place,
 * which is DHL's: the parcel is still in the line's warehouse or on its flight, so the row gives none.
 */
const DHL_PAKET_EXPECTS = /^The shipment is in transit to DHL\.?$/i;
export const linePaketPlace = (description: string, place: string): string =>
  DHL_PAKET_EXPECTS.test(description.trim()) && /^(?:DE|Germany)$/i.test(place.trim()) ? '' : place;
