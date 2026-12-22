const descriptions = new Map([
  ['VESS', 'On Vessel'],
  ['DISC', 'Discharged'],
  ['OUTG', 'Out Gated'],
  ['ERET', 'Empty container returned'],
]);

export function scanDescription(code: string): string {
  return descriptions.get(code) ?? code;
}

export function scanStage(code: string): 'in_transit' | 'delivered' | undefined {
  // The consignee brought the container back empty: the cargo is out of it.
  if (code === 'ERET') return 'delivered';
  return code === 'VESS' || code === 'DISC' || code === 'OUTG' ? 'in_transit' : undefined;
}
