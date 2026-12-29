import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// Česká pošta names each row with a state code. Numeric codes are the ones its
// ePOST documentation lists; codes with a leading dash and P codes are its
// tracking service's own, for data, sorting and Balíkovna steps.
const CODES: Readonly<Record<string, Stage>> = {
  // The sender's data, before Česká pošta has the item.
  '-M': 'registered',
  '-L': 'registered',
  '21': 'accepted',
  // The same posting under another code, the first row with a post office.
  '01': 'accepted',
  // The posting abroad, as Česká pošta relays an item sent to it from another post: that post's first scan.
  'A1': 'accepted',
  '-F': 'in_transit',
  '-I': 'in_transit',
  '-B': 'in_transit',
  // On its way to the Balíkovna pickup point that will hold it.
  '-K': 'in_transit',
  // An item sent abroad on its way to the office of exchange, then at the destination post's sorting centre.
  '-E': 'in_transit',
  'I2': 'in_transit',
  '75': 'in_transit',
  // Abroad, as the destination post reports the item: sent there, taken in or held by its office
  // of exchange, cleared by its customs, then on to its delivery. None is an acceptance from the sender.
  'C1': 'in_transit',
  'C5': 'in_transit',
  // Česká pošta's own office of exchange taking in an item from abroad, after the origin post sent it (C5).
  'D8': 'in_transit',
  '-C': 'in_transit',
  'EZ': 'in_transit',
  'FB': 'in_transit',
  'F1': 'in_transit',
  'G1': 'in_transit',
  // Reached the delivery office or depot, where it is prepared for delivery.
  '51': 'in_transit',
  '8D': 'in_transit',
  '8T': 'in_transit',
  '8U': 'in_transit',
  '8Z': 'in_transit',
  // Prepared for another delivery after a missed one, or at a depot before an item bound abroad leaves: no round yet.
  '8O': 'in_transit',
  // On the way to a post office, right after the posting.
  '8Q': 'in_transit',
  '53': 'out_for_delivery',
  // Waits at a post office, after a failed attempt or as addressed, at home or abroad as the destination post reports it.
  '81': 'ready_for_pickup',
  '82': 'ready_for_pickup',
  'P2': 'ready_for_pickup',
  'Hz': 'ready_for_pickup',
  'G3': 'ready_for_pickup',
  '91': 'delivered',
  // Delivered abroad, as the destination post reports it.
  'I1': 'delivered',
  '9V': 'returned',
  // A return under way, for the reason the code gives: not delivered and not back yet.
  '95': 'exception',
  '96': 'exception',
  '97': 'exception',
  '98': 'exception',
  '9B': 'exception',
  '9E': 'exception',
  'P3': 'exception',
  // Cancelled: the sender did not hand the item over in time.
  '13': 'exception',
  // Damaged.
  '8E': 'exception',
};

/** The codes that send an item back: a delivery after one reaches the sender. */
export const RETURN_STARTS: ReadonlySet<string> = new Set(['95', '96', '97', '98', '9B', '9E', 'P3']);

// Messages to the recipient and bookkeeping: no movement, so the item keeps its stage.
const NOTICES = new Map<string, string>([
  ['42', 'A text message to the recipient.'],
  ['43', 'An email to the recipient.'],
  ['-H', 'The Czech number given to an item from abroad.'],
  ['QB', 'The clock of a delivery attempt; the courier\'s position beside it is not read.'],
]);

// Codes whose meaning for the delivery is unclear, left without a stage.
const UNSTAGED = new Map<string, string>([
  ['88', 'The item left the register; the code does not say whether it moved on or was written off.'],
]);

// Česká pošta's delivery code on an item it sends abroad: its hand-over to the destination's partner, which
// delivers it. The item is on its way, not with its recipient.
const HANDED_ABROAD = /^handed over to a partner for delivery abroad\.?$/;

export function ceskaPostaCodeStage(code: string, wording = ''): Stage | undefined {
  if (code === '91' && HANDED_ABROAD.test(wording.trim().toLowerCase())) return 'in_transit';
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}

export function isCeskaPostaNotice(code: string): boolean {
  return NOTICES.has(code);
}

/**
 * A row's stage from the code map, else from the shared wording rules. A code
 * neither knows stays without a stage, so it remains visible for review.
 */
export function ceskaPostaStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = ceskaPostaCodeStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (UNSTAGED.has(code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every row carries its code, which alone gives the stage. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? ceskaPostaCodeStage(code, wording) : undefined),
  gaps: [
    ...[...NOTICES].map(([code, note]) => ({ code, note: `${note} Not a movement: the item keeps the stage it had.` })),
    ...[...UNSTAGED].map(([code, note]) => ({ code, note })),
  ],
};
