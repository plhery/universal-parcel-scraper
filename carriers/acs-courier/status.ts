import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The English wording of the scans in ACS's full history. Scans carry no
 * code. A label printed by the sender's software or the branch's pickup list
 * records data, not the parcel; the courier's collection is the pickup from
 * the sender. "On delivery" is the parcel handed to a courier for delivery,
 * and SmartPoint is ACS's network of lockers and partner points.
 */
const SCANS: Readonly<Record<string, Stage>> = {
  'Print ACSConnect/WebTools label': 'registered',
  'Print take delivery status': 'registered',
  'Pick-up from sender': 'accepted',
  // The same collection, worded short: the parcel's first scan, before its departure.
  'Pick-up': 'accepted',
  'Departure to destination': 'in_transit',
  'Transit from HUB': 'in_transit',
  'Arrival-departure from HUB': 'in_transit',
  'Arrival to': 'in_transit',
  // The same wording as shown, without the branch it leaves out.
  'Arrival': 'in_transit',
  'On delivery': 'out_for_delivery',
  // The fourth milestone of the shortened history, on the morning of the round.
  'With the courier': 'out_for_delivery',
  'Shipment placed in SmartPoint': 'ready_for_pickup',
  // The fourth milestone as a locker, and the delivery that ends the shortened history, from a courier or a locker.
  'At the ACS Locker': 'ready_for_pickup',
  'Shipment delivery': 'delivered',
  'Not delivered': 'failed_attempt',
  'Delivery to consignee': 'delivered',
  'Delivery via SmartPoint': 'delivered',
};

/** Wording that names the next branch after it, as in "Departure to destination EXAMPLE 2". */
const PREFIXES: readonly (readonly [string, Stage])[] = [['departure to destination ', 'in_transit']];

/** A failed delivery with its reason, as the adapter writes it. */
const UNDELIVERED = 'not delivered (';
// The reasons ACS lists under its status 1, denial of delivery: the charge refused or not payable, the parcel not
// accepted, the recipient dead. Another round does not follow them.
const REFUSED = /^not delivered \((?:refus|denial|αρνηση|μη αποδοχη|αδυναμια πληρωμης|απεβιωσε)/;

/** Messages to the recipient: no movement, so the parcel keeps its stage. */
const NOTICES = ['SENT NOTIFICATION', 'SENT EMAIL NOTIFICATION', 'New delivery instructions received'];
// "An update was sent via email, Viber, SMS" names the ways it was sent; the rating invitation follows the delivery.
const SENT = /^(?:an update|a service rating invitation) was sent via /;

const SCAN_KEYS = new Map(Object.entries(SCANS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
const NOTICE_KEYS = new Set(NOTICES.map(normalizeStatusWording));

/** The stage the wording alone gives a scan, if any. */
export function acsScanStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  if (key.startsWith(UNDELIVERED)) return REFUSED.test(key) ? 'exception' : 'failed_attempt';
  return SCAN_KEYS.get(key) ?? PREFIXES.find(([prefix]) => key.startsWith(prefix) && key.length > prefix.length)?.[1];
}

/**
 * The milestones of the shortened history the Greek site shows, by their
 * `controlPid`: 200 and 201 are ACS's hubs in Athens and Thessaloniki. The
 * fourth is a courier's round or a locker, which only its wording tells apart,
 * 401, 402 and 501 are messages, and 500 is the delivery or the recipient's new
 * instructions.
 */
const MILESTONES = new Map<number, Stage>([[100, 'accepted'], [200, 'in_transit'], [201, 'in_transit'], [300, 'in_transit'], [600, 'delivered']]);

export function acsMilestoneStage(id: number): Stage | undefined {
  return MILESTONES.get(id);
}

export function isAcsNotice(wording: string): boolean {
  const key = normalizeStatusWording(wording);
  return NOTICE_KEYS.has(key) || SENT.test(key);
}

/** One of the parcel's summary statuses: its English hint and its stage. */
interface AcsSummary {
  readonly wording: string;
  readonly stage: Stage;
  /** The newest scan's stage replaces it, when there is one. */
  readonly scansDecide?: boolean;
}

/**
 * The summary statuses the API's own list (`/api/parcels/shipment-statuses`)
 * defines, by id, with the English hint the page shows. Delivery problems,
 * returns and a delivered parcel settle the parcel's stage. An in-transit
 * summary leaves it to the scans, which say whether the parcel is out for
 * delivery or waiting at a SmartPoint. The list words status 5 "In Transit"
 * and describes it as damage or any other cause. Status 9, "Pending" in
 * English and "awaiting resolution" in Greek, follows a scan that already
 * says what went wrong, such as a failed delivery to a wrong address, so the
 * scans decide it too.
 */
const SUMMARIES = new Map<number, AcsSummary>([
  [1, { wording: 'Denial of delivery', stage: 'exception' }],
  [2, { wording: 'Attention required', stage: 'exception' }],
  [3, { wording: 'Absent', stage: 'failed_attempt' }],
  [4, { wording: 'Delivered', stage: 'delivered' }],
  [5, { wording: 'In Transit', stage: 'in_transit', scansDecide: true }],
  [6, { wording: 'Return in transit to sender', stage: 'exception' }],
  [7, { wording: 'Returned to sender', stage: 'returned' }],
  [8, { wording: 'In Transit', stage: 'in_transit', scansDecide: true }],
  [9, { wording: 'Pending', stage: 'exception', scansDecide: true }],
]);

export function acsSummary(id: number): AcsSummary | undefined {
  return SUMMARIES.get(id);
}

/**
 * Full-history scans carry wording only, and notices are left without a stage
 * on purpose. A milestone of the shortened history carries its three-digit id;
 * a summary status is the provider code of a parcel without scans.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code === null ? acsScanStage(wording)
    : /^\d{3}$/.test(code) ? MILESTONES.get(Number(code)) ?? acsScanStage(wording)
      : /^\d$/.test(code) ? SUMMARIES.get(Number(code))?.stage : undefined,
  gaps: [
    { code: '400', note: "The fourth milestone is a courier's round or a SmartPoint locker, which only its wording tells apart." },
  ],
  // A message comes with a milestone's id in the shortened history and without one in the full history.
  gapNote: (_code, wording) => (isAcsNotice(wording) ? 'A message to the recipient or from them, not a movement: the parcel keeps the stage it had.' : undefined),
};
