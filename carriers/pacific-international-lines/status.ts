const transit = new Set(['vessel loading', 'vessel discharge', 'truck gate out from i/b terminal']);

export function scanStage(description: string): 'accepted' | 'in_transit' | 'delivered' | undefined {
  const wording = description.toLowerCase();
  if (wording === 'truck gate in to o/b terminal') return 'accepted';
  // The consignee brought the container back empty: the cargo is out of it.
  if (wording === 'i/b empty container returned') return 'delivered';
  return transit.has(wording) ? 'in_transit' : undefined;
}
