import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The specific scan code takes precedence over its broader state label: an
// unsuccessful delivery can still carry the state DOR (in delivery).
const CODES: Record<string, ClassifiedStatus> = {
  P_REJ_KN1: { status: 'pending', stage: 'registered' },
  P_NAD: { status: 'in_transit', stage: 'accepted' },
  P_PZL: { status: 'in_transit', stage: 'in_transit' },
  P_WZL: { status: 'in_transit', stage: 'in_transit' },
  P_WEOC: { status: 'in_transit', stage: 'in_transit' },
  P_WYPL: { status: 'in_transit', stage: 'in_transit' },
  P_WEPL: { status: 'in_transit', stage: 'in_transit' },
  P_WYOC: { status: 'in_transit', stage: 'in_transit' },
  P_ZWC: { status: 'in_transit', stage: 'customs' },
  P_ZWOLDDOR: { status: 'in_transit', stage: 'customs' },
  P_WPUCPP: { status: 'in_transit', stage: 'customs' },
  P_WD: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // The Polish answer can give the scan of an item in delivery under this code where the English gives P_WD.
  P_WDML: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // An item sent on for another round after an attempt, which its own code records, and its wait at the office.
  P_NDD: { status: 'in_transit', stage: 'in_transit' },
  // Its event list files these in delivery: made ready for the round, booked at the office to wait for the round, brought
  // to the point before it can be collected there (P_PWP), and another round asked for by the sender.
  P_KOD: { status: 'in_transit', stage: 'in_transit' },
  P_DKAOD: { status: 'in_transit', stage: 'in_transit' },
  P_DDP: { status: 'in_transit', stage: 'in_transit' },
  P_ZPD: { status: 'in_transit', stage: 'in_transit' },
  P_PPDN: { status: 'in_transit', stage: 'accepted' },
  P_WPUCWKP: { status: 'in_transit', stage: 'customs' },
  P_ZPUCPP: { status: 'in_transit', stage: 'customs' },
  P_ZPUCWKP: { status: 'in_transit', stage: 'customs' },
  // A notice left, with the item at the office or due for another round, and an attempt that failed
  // or was made at the sender's request: Poczta Polska's event list names each.
  P_A: { status: 'exception', stage: 'failed_attempt' },
  P_ADR: { status: 'exception', stage: 'failed_attempt' },
  P_APP: { status: 'exception', stage: 'failed_attempt' },
  P_ND: { status: 'exception', stage: 'failed_attempt' },
  P_ZPNP: { status: 'exception', stage: 'failed_attempt' },
  P_NDB: { status: 'exception', stage: 'exception' },
  P_KWD: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The second notice, days after the first and with no round between: the list words it "item can be collected at the post office".
  P_PA: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  P_DKAO: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  P_PWP: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The way back to the sender starts; the sender's delivery ends it.
  P_NDZ: { status: 'exception', stage: 'exception' },
  P_ZDUN: { status: 'exception', stage: 'exception' },
  P_ZZPZ: { status: 'exception', stage: 'exception' },
  P_ZZP: { status: 'exception', stage: 'exception' },
  P_D: { status: 'delivered', stage: 'delivered' },
  P_DS: { status: 'delivered', stage: 'delivered' },
  P_S: { status: 'delivered', stage: 'delivered' },
  P_ZPNA: { status: 'delivered', stage: 'delivered' },
  // Collected by the recipient at the office or a point: its state reads "picked up at the point".
  P_OWU: { status: 'delivered', stage: 'delivered' },
  P_OWP: { status: 'delivered', stage: 'delivered' },
};
// Codes the widget shows as failed deliveries that Poczta Polska's event list does not name.
const FAILED_DELIVERY = new Set(['P_NDZK', 'P_NDPD', 'P_R', 'P_NDZAP', 'P_NDZKON', 'P_CZDKN', 'P_NDPJ']);

// Rows that move nothing, by Poczta Polska's event list.
const MOVES_NOTHING: Readonly<Record<string, string>> = {
  P_ROZL_CEL: 'It books the duty collected at delivery, days after the item has gone: the scan before it stays current.',
  P_PKN: 'A call to the recipient before the round that nobody answered, not an attempt at the door: the scan before it stays current.',
  P_PKP: 'A call to the recipient before the round: the scan before it stays current.',
  P_ADRK: 'A correction of a notice left for another round: the scan before it stays current.',
};

export function classifyPocztaPolskaStatus(code: string): ClassifiedStatus | undefined {
  if (Object.hasOwn(CODES, code)) return CODES[code];
  if (FAILED_DELIVERY.has(code)) return { status: 'exception', stage: 'exception' };
  return undefined;
}

/**
 * What the map says about one scan: its code, as the adapter reads it. On the way back to the
 * sender the adapter reads a delivery as the return and a movement as the return under way, which the
 * code alone does not show.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? classifyPocztaPolskaStatus(code)?.stage : undefined),
  gaps: Object.entries(MOVES_NOTHING).map(([code, note]) => ({ code, note })),
};

/**
 * A scan that sends the item back to its sender: the return code, the one that
 * takes it back from a point, or any scan in the returned state (ZW). Everything after it travels back.
 */
export function startsPocztaPolskaReturn(code: string, state: string): boolean {
  return code === 'P_NDZ' || code === 'P_ZZP' || state === 'ZW';
}

/** The round, under either of its codes. */
export function isPocztaPolskaRound(code: string): boolean {
  return code === 'P_WD' || code === 'P_WDML';
}

/** An item's departure from Poland. */
export function leavesPoland(code: string): boolean {
  return code === 'P_WYPL';
}

/** An item's arrival at Poland's office of exchange. */
export function entersPoland(code: string): boolean {
  return code === 'P_WEPL';
}

/** Whether a scan moves nothing, as a customs settlement days after the delivery, so it never decides the current status. */
export function movesNothing(code: string): boolean {
  return Object.hasOwn(MOVES_NOTHING, code);
}
