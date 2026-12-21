import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * HayPost's scan wordings in English. Most are the names of the UPU's IPS
 * events, which HayPost and the posts abroad record, followed by the leg in
 * brackets: "(Otb)" outward, "(Inb)" inward, "(EDI-received)" a scan the
 * sending post reported as data. The map keys the name without the leg, which
 * changes only the outward customs scan's stage.
 */
export const HAYPOST_EVENTS: Readonly<Record<string, Stage>> = {
  'Receive item from customer': 'accepted',
  'Receive item at office of exchange': 'in_transit',
  'Insert item into bag': 'in_transit',
  'Send item abroad': 'in_transit',
  'Send item to customs': 'customs',
  // Customs recorded its status for the item.
  'Record item customs information': 'customs',
  // Customs released the item into the post's network; it is not a return to the sender.
  'Return item from customs': 'in_transit',
  'Send item to domestic location': 'in_transit',
  // The office that hands the item over received it.
  'Receive item at location': 'in_transit',
  'Receive item at delivery office': 'in_transit',
  // The destination post's arrival at the office that will hand the item over, in its own words rather than IPS's.
  'Item was delivered to the postal office': 'in_transit',
  'Receive item at sorting centre': 'in_transit',
  'Send item out for physical delivery': 'out_for_delivery',
  'Unsuccessful item delivery attempt': 'failed_attempt',
  // IPS's record of an item not delivered, with the reason and what happens next after it.
  'The notification was sent to the customer': 'failed_attempt',
  'Receive item at collection point for pick-up': 'ready_for_pickup',
  'Deliver item': 'delivered',
  // An express item's own events, without a leg: "Retured" is Haypost's spelling.
  'Receive Express item from customer': 'accepted',
  'Received Express item at Office of Exchange': 'in_transit',
  'Send Express item to customs': 'customs',
  'Retured Express item from customs': 'in_transit',
  'Send Express item abroad': 'in_transit',
};

const EVENTS = new Map(Object.entries(HAYPOST_EVENTS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
// The leg IPS names after an event.
const LEG = /\s*\((?:inb|otb|dom|edi-received)\)\s*$/i;
// The reason the scan gives, after the event.
const DETAIL = ': ';

// Customs on the outward leg clears the item for export at the office of exchange; it goes on abroad.
const OUTWARD = /\(otb\)\s*$/i;
const EXPORT_CUSTOMS = normalizeStatusWording('Send item to customs');

/** The stage the map gives a scan's wording, without its reason, if it knows it; the leg matters only for export customs. */
export function haypostEventStage(wording: string): Stage | undefined {
  const event = wording.split(DETAIL)[0]!;
  const name = normalizeStatusWording(event.replace(LEG, ''));
  return name === EXPORT_CUSTOMS && OUTWARD.test(event) ? 'in_transit' : EVENTS.get(name);
}

/** A scan's stage from its wording, else the shared wording rules, else nothing, which keeps it visible for review. */
export function haypostStage(wording: string): ClassifiedWording | null {
  const mapped = haypostEventStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The scans carry no codes; the wording sets the stage, and the map leaves nothing out on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => haypostEventStage(wording),
  gaps: [],
};
