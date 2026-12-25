const transit = new Set(['Vessel departed', 'Vessel arrived', 'Discharged from vessel', 'Ready for delivery']);

export function scanStage(description: string): 'registered' | 'in_transit' | 'delivered' | undefined {
  if (description === 'Booked') return 'registered';
  if (description === 'Delivered') return 'delivered';
  return transit.has(description) ? 'in_transit' : undefined;
}
