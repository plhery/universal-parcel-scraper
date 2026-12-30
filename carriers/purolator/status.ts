import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// Event codes observed in the official anonymous tracking service. The
// website's lifecycle rail combines these into much broader presentation states.
const codes: Record<string, ClassifiedStatus> = {
  '3000': { status: 'pending', stage: 'registered' },
  '3010': { status: 'pending', stage: 'registered' },
  '2300': { status: 'in_transit', stage: 'accepted' },
  '2380': { status: 'in_transit', stage: 'accepted' },
  // The driver's collection at the shipper's site, before the terminal records the pickup (2380).
  '2385': { status: 'in_transit', stage: 'accepted' },
  // Another pickup scan worded as 2300 and 2380: Purolator collected the parcel, its first custody.
  '2500': { status: 'in_transit', stage: 'accepted' },
  '0200': { status: 'in_transit', stage: 'in_transit' },
  '0300': { status: 'in_transit', stage: 'in_transit' },
  // Delays from a missed connection, a late train or a sorting error (4300); the parcel keeps moving.
  '0500': { status: 'in_transit', stage: 'in_transit' },
  '0510': { status: 'in_transit', stage: 'in_transit' },
  '1300': { status: 'in_transit', stage: 'in_transit' },
  '1310': { status: 'in_transit', stage: 'in_transit' },
  '4020': { status: 'in_transit', stage: 'in_transit' },
  '4060': { status: 'in_transit', stage: 'in_transit' },
  '4061': { status: 'in_transit', stage: 'in_transit' },
  '4300': { status: 'in_transit', stage: 'in_transit' },
  '7220': { status: 'in_transit', stage: 'in_transit' },
  '7520': { status: 'in_transit', stage: 'in_transit' },
  '7525': { status: 'in_transit', stage: 'in_transit' },
  '7810': { status: 'in_transit', stage: 'in_transit' },
  '4200': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  '4201': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // An address that needs correcting stops the parcel; once corrected it is
  // scheduled again, and a parcel the counter will hold is on its way there.
  '6500': { status: 'exception', stage: 'exception' },
  '6720': { status: 'in_transit', stage: 'in_transit' },
  '6550': { status: 'in_transit', stage: 'in_transit' },
  '9100': { status: 'in_transit', stage: 'in_transit' },
  // An unreadable label waits for an update, and a redirection the recipient asked for sends the parcel on.
  '6530': { status: 'exception', stage: 'exception' },
  '6730': { status: 'in_transit', stage: 'in_transit' },
  '9230': { status: 'exception', stage: 'failed_attempt' },
  '9250': { status: 'exception', stage: 'failed_attempt' },
  '9260': { status: 'exception', stage: 'failed_attempt' },
  // The round that did not deliver the parcel, which goes out again the next business day.
  '9330': { status: 'exception', stage: 'failed_attempt' },
  '9550': { status: 'in_transit', stage: 'ready_for_pickup' },
  // Nobody collected the parcel, which is to go back to the sender. The recipient can still have it redirected.
  '9620': { status: 'exception', stage: 'exception' },
  // 9000 is the delivery to the address, or to the counter that then holds the
  // parcel, which the parser tells by the pickup (9550) after it; 9500 is the
  // collection there. A second round has codes of its own: 4061, 4201, then 9001, its 9000.
  '9000': { status: 'delivered', stage: 'delivered' },
  '9001': { status: 'delivered', stage: 'delivered' },
  '9500': { status: 'delivered', stage: 'delivered' },
};

export function classifyPurolatorStatus(code: string): ClassifiedStatus | undefined {
  return Object.hasOwn(codes, code) ? codes[code] : undefined;
}

/** The codes of a delivery that can be the hand-over to a counter: the first round's, and the second's. */
export const HANDED_OVER: ReadonlySet<string> = new Set(['9000', '9001']);

/** The parser's wording for a delivery to the counter that then holds the parcel, which Purolator words as any other. */
export const AT_COUNTER = 'Delivered to the pickup counter';

/** What the map says about one scan: its code, as the parser stores it, and the wording of a delivery to the counter. */
export const statusMap: CarrierStatusMap = { stage: (code, wording) => (code && HANDED_OVER.has(code) && normalizeStatusWording(wording) === normalizeStatusWording(AT_COUNTER) ? 'ready_for_pickup'
  : code ? classifyPurolatorStatus(code)?.stage : undefined),
  gaps: [{ code: '6600', note: "A label's new number, recorded minutes before the shipper's label: a notice, not a movement." }] };
