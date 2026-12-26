import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CODES = new Map<string, ClassifiedStatus>([
  ['100', { status: 'pending', stage: 'registered' }],
  // The label voided after it was created: no parcel is coming under the number.
  ['101', { status: 'exception', stage: 'exception' }],
  // A pickup exception: GOFO has not received the parcel from the sender's warehouse yet.
  ['802', { status: 'pending', stage: 'registered' }],
  // GOFO's driver has set out to collect the parcel from the sender, then has it.
  ['216', { status: 'pending', stage: 'registered' }],
  ['801', { status: 'in_transit', stage: 'accepted' }],
  // A shipping partner collected the parcel for GOFO, before GOFO's sorting center scans it, under either code.
  ['813', { status: 'in_transit', stage: 'accepted' }],
  ['816', { status: 'in_transit', stage: 'accepted' }],
  ...['200', '201', '202', '203', '411', '412', '414', '612', '810', '820'].map(code => [code, { status: 'in_transit', stage: 'in_transit' }] as [string, ClassifiedStatus]),
  ['208', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A delivery attempt that failed, whatever reason follows the comma.
  ['206', { status: 'exception', stage: 'failed_attempt' }],
  // Back at GOFO's facility after a failed attempt, for another: GOFO's own summary stays Transit, not its Returned.
  ['209', { status: 'in_transit', stage: 'in_transit' }],
  // A round that ended without the parcel delivered, written that night with no attempt or reason: GOFO's summary keeps
  // the parcel in Transit, and it goes out again.
  ['306', { status: 'in_transit', stage: 'in_transit' }],
  // The address is wrong or incomplete: the parcel waits for details. Once they are in, the corrected address moves it on.
  // GOFO writes it on a hub's arrival (322), or the day after a failed attempt for that reason (601).
  ['322', { status: 'exception', stage: 'exception' }],
  // GOFO is looking for what went wrong with the delivery.
  ['300', { status: 'exception', stage: 'exception' }],
  ['601', { status: 'exception', stage: 'exception' }],
  ['225', { status: 'in_transit', stage: 'in_transit' }],
  // The parcel goes back to the sender: the return started, booked at the station, then on its way.
  ...['602', '614', '818'].map(code => [code, { status: 'exception', stage: 'exception' }] as [string, ClassifiedStatus]),
  ['205', { status: 'delivered', stage: 'delivered' }],
]);

// GOFO's first physical scan after the label: 202 also names later hubs on the way.
const ORIGIN_HUB = /^arrived at gofo regional origin hub$/i;

export function gofoStatus(code: string, wording = ''): ClassifiedStatus | undefined {
  return code === '202' && ORIGIN_HUB.test(wording.trim()) ? { status: 'in_transit', stage: 'accepted' } : CODES.get(code);
}

/**
 * GOFO's summary of a parcel, one of the groups its page sorts parcels into: Processing, Transit, Delivered, Alert
 * or Returned. Only Transit is read, for a newest scan whose code the map does not know: a delivery needs its
 * wording, and what the other groups hold has not been seen.
 */
export function gofoSummaryStatus(summary: unknown): ClassifiedStatus | undefined {
  return summary === 'Transit' ? { status: 'in_transit', stage: 'in_transit' } : undefined;
}

/** GOFO's scans that send the parcel back, by code: the return started at the station, booked there, then under way. */
const RETURN_STARTED = '602';
const RETURN_ON_ITS_WAY: ReadonlySet<string> = new Set(['614', '818']);
/** The same scans' words, for a copy of GOFO's history that keeps no code. */
const RETURN_WORDINGS: ReadonlySet<string> = new Set(['return initiated', 'return to sender processed', 'in transit, return in progress']);

export const returnOnItsWay = (code: string | null | undefined): boolean => RETURN_ON_ITS_WAY.has(code ?? '');

export function startsGofoReturn(code: string | null | undefined, wording: string): boolean {
  return code ? code === RETURN_STARTED || returnOnItsWay(code) : RETURN_WORDINGS.has(wording.trim().toLowerCase());
}

/** What a scan of a parcel on its way back says: a movement is the return under way, a delivery the sender's. */
export function gofoReturnStatus({ stage }: ClassifiedStatus): ClassifiedStatus {
  const back = returnLegStage(stage);
  return { status: languageStageStatus(back), stage: back };
}

/** By code; the parser refuses a delivery code whose wording is not a delivery. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const stage = code ? gofoStatus(code, wording)?.stage : undefined;
    return stage === 'delivered' && !/^delivered(?:,|$)/.test(wording) ? undefined : stage;
  },
  gaps: [],
  returnTrip: "Once GOFO starts a return, its hubs word the parcel's way back like any other trip, and the delivery that ends it is the sender's.",
  startsReturn: startsGofoReturn,
};
