/**
 * The shipment number the API expects. Planzer prints `reference.shipment`
 * composites (`87979.0061660090`); only the shipment half is looked up, without
 * its leading zeros. The app stores numbers without dots, so a 5-digit
 * reference followed by a zero-padded 10-digit shipment is split the same way.
 */
export function planzerShipmentNumber(trackingNumber: string): string {
  const raw = trackingNumber.includes('.')
    ? trackingNumber.split('.', 2)[1] ?? ''
    : /^\d{5}(0\d{9})$/.exec(trackingNumber)?.[1];
  if (raw === undefined) return trackingNumber;
  return raw.replace(/^0+/, '') || raw;
}
