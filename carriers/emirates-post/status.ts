import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CODES = new Map<string, Stage>([
  ['P-58', 'accepted'], ['P-1', 'in_transit'], ['P-61', 'in_transit'],
  ['P-139', 'customs'], ['P-141', 'in_transit'], ['P-9', 'in_transit'],
  ['P-145', 'exception'], ['P-175', 'in_transit'], ['P-8', 'in_transit'],
  ['P-51', 'ready_for_pickup'], ['P-14', 'out_for_delivery'], ['P-177', 'out_for_delivery'],
  ['P-53', 'delivered'], ['CLC12', 'delivered'],
  // A delivery attempt that failed.
  ['CLC14', 'failed_attempt'],
  // An item announced before the counter takes it, then the inbound leg at the destination: arrival
  // in its country, import customs, the onward dispatch and the delivery depot holding it.
  ['CLC0', 'registered'], ['CLC55', 'in_transit'],
  // The booking for a courier and its place on the courier's pickup round, before Emirates Post has the item; the item
  // sent on inside the UAE, and sent abroad.
  ['At Dispatcher', 'registered'], ['Allotted', 'registered'], ['CLC9', 'in_transit'], ['CLC4', 'in_transit'],
  ['P-10', 'in_transit'], ['P-78', 'customs'], ['P-65', 'in_transit'], ['P-143', 'in_transit'],
  // The destination's delivery hub taking the item in, after its dispatch abroad: no round yet.
  ['P-62', 'in_transit'],
]);

export function emiratesPostStage(code: string, description: string): ClassifiedWording | null {
  const stage = CODES.get(code);
  if (stage) return { stage, source: 'carrier_map' };
  const wording = classifyWording(description, 'in_transit');
  return wording.source === 'none' ? null : wording;
}

export const statusMap: CarrierStatusMap = { stage: code => code ? CODES.get(code) : undefined, gaps: [] };
