import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';

// GLS's words for a delivery, with or without "/ dropped off", and any row that names GLS.
const GLS_DELIVERED = /^the parcel has been delivered(?: \/ dropped off)?\.?$/i;
const GLS = /\bGLS\b/;
const TO_RECIPIENT = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup']);

/**
 * GLS's delivery to Vinted Go's hub, in a provider's copy of GLS's history on a parcel filed under Vinted Go. A seller
 * can hand such a parcel to GLS, which drops it at Vinted Go's sorting centre and calls that a delivery; Vinted Go then
 * takes it to the buyer's locker. GLS's round to a recipient always comes with its own scan first ("expected to be
 * delivered during the day"), so a delivery without a round or a pickup before it is that drop: on the way.
 */
export function withVintedGoDrop(result: CarrierResult, carrier?: string | null): CarrierResult {
  const events: CarrierEvent[] = Array.isArray(result.events) ? result.events : [];
  if (carrier !== 'vinted-go' || !events.some((event) => GLS.test(event.description ?? ''))) return result;
  // Newest first: the oldest scan of a round is the last one.
  const round = events.reduce((oldest, event, index) => (TO_RECIPIENT.has(event.stage ?? '') ? index : oldest), -1);
  const read = events.map((event, index): CarrierEvent => (event.stage === 'delivered' && index > round
    && GLS_DELIVERED.test((event.description ?? '').trim()) ? { ...event, stage: 'in_transit', stage_source: 'carrier_map' } : event));
  const current = read.findIndex((event) => event.stage && event.stage !== 'pending');
  if (current < 0 || read[current] === events[current]) return { ...result, events: read };
  const rest = { ...result };
  delete rest.delivered_at;
  return { ...rest, events: read, status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' };
}
