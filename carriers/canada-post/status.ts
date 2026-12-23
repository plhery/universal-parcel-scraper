import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The official client's package enum and English translations. */
export const CANADA_POST_STATUS_STAGE: Readonly<Record<string, Stage>> = {
  HalfAccepted: 'registered', FullAccepted: 'accepted', InTransit: 'in_transit',
  InTransitAlert: 'exception', FullProgressAlert: 'exception', FullProgress: 'out_for_delivery',
  HalfDelivered: 'failed_attempt', ReadyPickup: 'ready_for_pickup', Delivered: 'delivered',
  '0': 'registered', '1': 'accepted', '2': 'in_transit', '3': 'exception', '4': 'exception',
  '5': 'out_for_delivery', '6': 'failed_attempt', '7': 'ready_for_pickup', '8': 'delivered',
};

export function canadaPostPackageStage(code: string): Stage | null {
  return Object.hasOwn(CANADA_POST_STATUS_STAGE, code) ? CANADA_POST_STATUS_STAGE[code]! : null;
}

/**
 * Scan codes, four digits as the replies give them, by stage. The replies' own scans gave most of them; the rest are the
 * event identifiers of Canada Post's developer pages (linked in the README), read by their descriptions.
 */
const SCANS: readonly (readonly [Stage, string])[] = [
  ['registered', '3000 3002'],
  ['accepted', '1300 1301 1302 1303 2300 4000'],
  // Processing, arrivals and departures between facilities, the partner's included.
  ['in_transit', '0100 0102 0104 0105 0106 0107 0170 0175 0804 1240 1241 1244 2500 2501 0400 0405 0410 0113 0114 0115 0116'],
  // A detour after a processing error, and a new label put on at a processing plant between two processing scans.
  ['in_transit', '0172 0198'],
  // On its way to the post office or locker where it will wait, once its locker term is over too.
  ['in_transit', '1703 1705 0629'],
  // A hold the recipient asked for, one without a reason, and a new address: the item waits for its delivery.
  ['in_transit', '1410 2410 4700 1484 1494 1480 1490 1444'],
  // Canada Post putting the delivery off to the next business day, before any round, or warning that it may be late:
  // ordinary processing follows both.
  ['in_transit', '0621 0622 0623 0624 0625 0626 0627 0628 0159 0160 0161 0162 0163'],
  // International legs. A customs release moves the item on rather than holding it.
  ['in_transit', '0130 0815 0900 0909 0910 4100 4202 4310 4311 4450 4500 4550 4600 4900 4950 5201 8901'],
  // An item sent back to customs for an appeal of its duties waits for them again.
  ['customs', '0127 0700 0701 0800 0802 0810 2601 4330 4400 1487 1495'],
  ['out_for_delivery', '0174 0500'],
  // Left in an automated parcel locker: its collection is a scan of its own (1406).
  ['ready_for_pickup', '0156 1405 1407 1701 2407'],
  // A notice card, a business closed, or the round's item rescheduled for the next business day, a scan of type
  // Attempted the tracking page words "Delivery Attempt Made / Rescheduled for delivery next business day".
  ['failed_attempt', '0630 1411 1414 1435 1436 1437 1438 1443 1479 1488 2411 2414'],
  ['delivered', '1406 1408 1409 1421 1422 1423 1424 1425 1426 1427 1428 1429 1430 1431 1432 1433 1434 1441 1442 1461 1462 1463 '
    + '1465 1466 1467 1468 1469 1471 1472 1473 1475 1476 1496 1498'],
  // Held for its address or papers, or damaged, disposed of, or not deliverable at all.
  ['exception', '0117 0118 0120 0121 0150 0171 0173 0710 1412 1450 2412 0179 1483 1493 4650'],
  // On its way back to its sender, whatever the reason.
  ['exception', '0167 0168 0169 0181 0182 0183 0184 1100 1415 1416 1417 1418 1419 1420 1481 1482 1491 1492 2600 2802 3001'],
];
const SCAN_STAGE: Readonly<Record<string, Stage>> = Object.fromEntries(SCANS.flatMap(([stage, codes]) => codes.split(' ').map(code => [code, stage])));

export function canadaPostScanStage(code: string, description = ''): Stage | null {
  // A hold that names a post office or pickup point waits there for collection.
  if (code === '1410' && /post office|postal outlet|pick[ -]?up/i.test(description)) return 'ready_for_pickup';
  // The code of an item redirected to a new address also comes with the check of an address in doubt.
  if (code === '4700' && /^verifying recipient/i.test(description)) return 'exception';
  // The code of an arrival in Canada is also the developer pages' for a locker that could not take the item.
  if (code === '0700' && /^unable to deliver/i.test(description)) return 'failed_attempt';
  return Object.hasOwn(SCAN_STAGE, code) ? SCAN_STAGE[code]! : null;
}

/** The photo taken at delivery, a proof beside the delivery scan. */
export const PHOTO_CODE = '2001';

/** Notices that move nothing, and why. */
const NOTICES: ReadonlyMap<string, string> = new Map([
  ...['1200', '1203'].map(code => [code, 'A revised delivery date: the new date is the estimate, and the parcel does not move.'] as const),
  ...['1220', '1221', '1223', '1224', '1225'].map(code => [code, "The recipient's delivery preference: it moves nothing."] as const),
  ...['1210', '1214', '1215', '1216'].map(code => [code, 'Duty and taxes paid online or refunded: a payment, not a step of the parcel.'] as const),
  ...['1230', '1232', '1234', '1245'].map(code => [code, 'A redirection asked for, cancelled or refused: the item moves when a scan says so.'] as const),
  ...['0152', '0190', '2101'].map(code => [code, 'A payment or a transaction at the counter: it moves nothing.'] as const),
  [PHOTO_CODE, 'A delivery photo is available: it moves nothing, and the photo is not read.'],
]);

/** The signature captured at delivery, or given aloud, a proof beside the delivery scan. */
export const SIGNATURE_CODES: ReadonlySet<string> = new Set(['20', '21']);

/** The wording of a delivery on the way back: the return reached the sender. */
export const RETURNED_TO_SENDER = 'Returned to sender';

/** A code whose meaning is known, whether or not it carries a stage. */
export function isKnownCanadaPostScan(code: string): boolean {
  return canadaPostScanStage(code) !== null || NOTICES.has(code);
}

/**
 * What the map says about one scan by its code, else its wording, as the
 * parser stages it. Every scan carries its code.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (!code || SIGNATURE_CODES.has(code)) return undefined;
    const stage = canadaPostScanStage(code, wording) ?? canadaPostStage(wording) ?? undefined;
    return stage === 'delivered' && wording === normalizeStatusWording(RETURNED_TO_SENDER) ? 'returned' : stage;
  },
  gaps: [
    ...[...SIGNATURE_CODES].map(code => ({ code, note: 'The signature captured at delivery: a proof beside the delivery scan, not a scan of its own.' })),
    ...[...NOTICES].map(([code, note]) => ({ code, note })),
  ],
};

export function canadaPostStage(text: string): Stage | null {
  const value = text.toLowerCase();
  if (/\b(?:will|may|might|would)\b.*\breturn(?:ed)?\b/.test(value)) return /notice|pick[ -]?up|collect/.test(value) ? 'ready_for_pickup' : null;
  // On its way back to its sender, then there.
  if (/\b(?:en\s?route|in transit)\b.*\bsender\b|\b(?:being returned|returning|return to sender)\b/.test(value)) return 'exception';
  if (/\breturned to (?:the )?sender\b/.test(value)) return 'returned';
  if (/\b(?:cannot|can't|could not|unable to) be delivered\b/.test(value)) return 'exception';
  if (/available for pick[ -]?up|held at (?:the )?post office/.test(value)) return 'ready_for_pickup';
  if (/delivery attempt|notice left|delivery notice|no answer|business closed|not delivered|unable to deliver|recipient not located/.test(value)) return 'failed_attempt';
  if (/\b(?:will|expected|scheduled)\b.*\bdelivered\b/.test(value)) return null;
  if (/\bdelivered\b/.test(value)) return 'delivered';
  if (/out for delivery/.test(value)) return 'out_for_delivery';
  // A completed release moves the item on; the shared rules tell it from a clearance still pending.
  if (/customs|clearance/.test(value)) return trackingLanguageStage(text) === 'in_transit' ? 'in_transit' : 'customs';
  // Sorted to the wrong depot and sent on its way again: a detour, not a problem to solve.
  if (/re-routed due to processing error/.test(value)) return 'in_transit';
  if (/exception|alert|delay|damaged|lost|seized|held/.test(value)) return 'exception';
  if (/manifest|label created|information (?:received|submitted)|order received|pre-shipment|waiting for item/.test(value)) return 'registered';
  if (/accepted|picked up|received by canada post|item arrived|arrived at/.test(value)) return 'accepted';
  if (/in transit|on its way|departed|processed|processing|distribution cent(?:re|er)|sorting/.test(value)) return 'in_transit';
  return null;
}

export function statusForStage(stage: Stage): CarrierStatus {
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'exception' || stage === 'failed_attempt' || stage === 'returned') return 'exception';
  if (stage === 'registered' || stage === 'pending') return 'pending';
  return 'in_transit';
}

export function canadaPostStatus(code: string, text: string): CarrierStatus {
  const stage = canadaPostPackageStage(code.trim()) ?? canadaPostStage(text);
  return stage ? statusForStage(stage) : 'unknown';
}
