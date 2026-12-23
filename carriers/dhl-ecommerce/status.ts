/**
 * DHL eCommerce wording and UTAPI status codes → product stage.
 *
 * UTAPI events carry both a free-text `description` and a coarse
 * `statusCode` (`pre-transit`, `transit`, `failure`, `delivered`). The
 * wording is the more precise of the two, so it is read first; the code is
 * the fallback, except for `delivered`, which is terminal and outranks an
 * intuitive translation of the text.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean as cleanText } from '../../core/transport/text.js';
import type { JsonObject } from '../../core/types.js';
import { uspsStage } from '../usps/status.js';

/** The same tag-stripping cleaner the projection uses (see adapter.ts). */
function clean(value: unknown, limit = 500): string {
  return typeof value === 'string' ? cleanText(value.replace(/<[^>]*>/g, ''), limit) : '';
}

// The duty of an export DHL collects from the buyer: due by the payment its e-mail asks for, then paid. The parcel waits
// at DHL's facility until then.
const DUTY = /^duty\/tax (?:assessed for package\b|payment received$)/;
// The UK round's parcel given to the courier who brings it to the door.
const DELIVERY_AGENT = /^forwarded to delivery agent$/;

// Webtrack's handover to the last-mile partner, usually USPS, before its own scans
// appear, and USPS accepting the parcel after it.
const PARTNER_HANDOVER = /^(?:tendered to (?:the )?delivery service provider|handed over to (?:the )?partner carrier)\b/;
const USPS_ACCEPTANCE = /^(?:shipment )?accepted by usps\b/;
// Abroad Webtrack can leave the handover out: these scans in the destination country are the partner's.
const PARTNER_ABROAD = /^(?:arrival at destination country|(?:processed|arrived) at local distribution cent(?:er|re)|arrived at delivery facility)\b/;

/**
 * Whether a scan shows the parcel with its last-mile partner: its handover, or for another partner than USPS, whose own
 * scans follow one, a scan of the leg abroad, a delivery round or the delivery.
 */
export function partnerHasParcel(description: unknown, partner?: string): boolean {
  const text = clean(description).toLowerCase();
  if (PARTNER_HANDOVER.test(text) || USPS_ACCEPTANCE.test(text)) return true;
  return partner !== undefined && partner !== 'usps'
    && (PARTNER_ABROAD.test(text) || ['out_for_delivery', 'delivered'].includes(stageFor({ description: text })));
}

const DEAD_LETTER = /^dead letter\b/;

/** Whether a scan says the parcel can neither be delivered nor go back to its sender. */
export function isDeadLetter(description: unknown): boolean {
  return DEAD_LETTER.test(clean(description).toLowerCase());
}

// USPS starts the way back with these words, and its facility scans and the delivery to the sender follow.
const RETURN_TO_SENDER = /return(?:ed|ing)? to (?:the )?sender/;

/** Whether a scan's wording starts the parcel's way back to its sender. */
export function startsReturn(description: unknown): boolean {
  return RETURN_TO_SENDER.test(clean(description).toLowerCase());
}

export function stageFor(event: JsonObject): string {
  const text = clean(event.description).toLowerCase();
  // With the delivered code the sender has the parcel.
  if (startsReturn(text)) return event.statusCode === 'delivered' ? 'returned' : 'exception';
  // The facility's return of a parcel to the customer that shipped it, with or without the reason in brackets.
  if (/^returned to (?:the )?customer(?: \[[^\]]{1,40}\])?$/.test(text)) return 'returned';
  // USPS's scans after the handover, which DHL relays in USPS's words, end a round as USPS's map reads them: an
  // address USPS could not deliver to ("Insufficient Address", "No Such Number") is a missed delivery, as on USPS's own row.
  if (/not delivered|unable to deliver|delivery attempt|delivery failed/.test(text) || uspsStage(text) === 'failed_attempt') return 'failed_attempt';
  // USPS's delivery sentence can name how the recipient got the parcel: "Delivered, Individual Picked Up at Post Office".
  if (text.startsWith('delivered, ') && uspsStage(text) === 'delivered') return 'delivered';
  // A carrier-reported problem that is neither a missed attempt nor a return.
  if (DEAD_LETTER.test(text) || /carrier exception|shipment exception|delivery exception|damaged|refused|address (?:incorrect|incomplete|unknown)|(?:incorrect|incomplete) address|lost in transit/.test(text)) return 'exception';
  // Sender-side drop-off scans (ha-dhl-nl#15) must never read as recipient
  // pickup: the parcel is entering the network, not awaiting collection.
  if (/picked.?up at (?:a )?parcel ?shop|drop(?:ped)? ?off at|handed in at/.test(text)) return 'accepted';
  if (/ready for (?:pickup|collection)|available for (?:pickup|collection)/.test(text)) return 'ready_for_pickup';
  if (/out for delivery/.test(text)) return 'out_for_delivery';
  if (DUTY.test(text)) return 'customs';
  // A cleared customs line, in either word order, is a step in transit.
  if (/customs|clearance/.test(text)) {
    return /customs.*(?:cleared|released)|clearance completed/.test(text)
      || trackingLanguageStage(typeof event.description === 'string' ? event.description : '') === 'in_transit' ? 'in_transit' : 'customs';
  }
  if (/label created|manifest data received|en route to dhl ecommerce or awaiting processing|currently awaiting shipment|electronic|information received/.test(text)) return 'registered';
  // USPS taking the parcel after DHL's handover is a step in transit, not its acceptance.
  if (USPS_ACCEPTANCE.test(text)) return 'in_transit';
  // The first mile through USPS: USPS taking the parcel from the sender, its legs on the way to DHL eCommerce's
  // facility and the security screening there before the export.
  if (/^received by usps$/.test(text)) return 'accepted';
  if (/^(?:enroute|package screened successfully)$/.test(text)) return 'in_transit';
  if (/package received at dhl|picked up|accepted/.test(text)) return 'accepted';
  if (/^(?:close bag|scanned into sack\/container)$/.test(text)) return 'in_transit';
  if (PARTNER_HANDOVER.test(text) || DELIVERY_AGENT.test(text)) return 'in_transit';
  // A last-mile partner's delay notice that names no hold: the parcel is still on its way.
  if (/^(?:possible|potential) delay$/.test(text)) return 'in_transit';
  // A terminal provider code outranks an intuitive translated label.
  if (event.statusCode === 'delivered') return 'delivered';
  const translated = trackingLanguageStage(typeof event.description === 'string' ? event.description : '');
  if (translated) return translated;
  switch (event.statusCode) {
    case 'transit': return 'in_transit';
    case 'pre-transit': return 'registered';
    case 'failure': return 'failed_attempt';
    default: return 'pending';
  }
}

export function statusFor(stage: string): CarrierStatus {
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (['exception', 'failed_attempt', 'returned'].includes(stage)) return 'exception';
  if (stage === 'registered' || stage === 'pending') return 'pending';
  return 'in_transit';
}

/**
 * What the map says about one scan. Its wording stages it as the adapter reads it, and a delivery
 * without more words is stored as "Delivered". Wording that only UTAPI's status code would stage stays open: the
 * stored scan does not keep that code.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    if (wording === 'delivered') return 'delivered';
    const stage = stageFor({ description: wording });
    return stage === 'pending' ? undefined : stage as Stage;
  },
  gaps: [],
};
