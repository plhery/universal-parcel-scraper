import { carrierIdFromName } from '../../core/catalog/hints.js';
import { returnTripOf } from '#status-maps';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { languageStageStatus } from '../../core/status/language.js';
import { returnLegStage, standingReturn } from '../../core/status/returnLeg.js';

/** The movements of a trip and a missed delivery, which on the way back are the return. */
const TRIP = new Set(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

/**
 * A provider's copy of a history whose carrier's own answer reads the scans after a return began as the trip
 * back (`returnTrip` on its status map), read the same way. From the oldest scan the carrier's map reads as the
 * return, every scan is on the return leg, its movements and the scans that start the return are the return under
 * way, an `exception`, and the sender's delivery is its end, `returned`. For a carrier that never says when the sender
 * has the parcel, they are all `returned`. The parcel's carrier is the one it was asked about, else the one the
 * provider names (`discovered_carrier`); a scan naming another carrier (`reporting_carrier`) starts and ends nothing. A
 * carrier can give a return up (`endsReturn`): that scan and those before it are left as they are. When a scan this
 * restages becomes the newest with a stage, the result's stage follows it.
 */
export function withReturnTrip(result: CarrierResult, carrier?: string | null): CarrierResult {
  const events: CarrierEvent[] = Array.isArray(result.events) ? result.events : [];
  const parcel = carrier && carrier !== 'unknown' ? carrier
    : typeof result.discovered_carrier === 'string' ? result.discovered_carrier : null;
  const back = parcel ? returnTripOf(parcel) : undefined;
  if (!back || !events.length) return result;
  const parcels = (event: CarrierEvent) => typeof event.reporting_carrier !== 'string' || carrierIdFromName(event.reporting_carrier) === parcel;
  const startsReturn = (event: CarrierEvent) => parcels(event) && back.starts(event.description ?? '');
  const start = standingReturn(events, startsReturn, (event, since) => parcels(event)
    && Boolean(back.ends?.(event.description ?? '', since.map(({ description }) => description ?? ''))));
  if (start < 0) return result;
  const restaged = new Set<CarrierEvent>();
  const trip = events.map((event, index): CarrierEvent => {
    if (index > start) return event;
    const stage = event.stage === 'delivered' ? 'returned' : back.stage;
    // The provider's rules can read the return itself otherwise, as an exception or as its end.
    if (!TRIP.has(event.stage ?? '') && (event.stage === stage || !startsReturn(event))) {
      return event.provider_leg === 'return' ? event : { ...event, provider_leg: 'return' };
    }
    const restagedEvent: CarrierEvent = { ...event, stage, stage_source: 'carrier_map', provider_leg: 'return',
      ...(event.stage === 'delivered' ? { description: 'Returned to the sender' } : {}) };
    restaged.add(restagedEvent);
    return restagedEvent;
  });
  const current = trip.find((event) => event.stage && event.stage !== 'pending');
  return { ...result, events: trip, ...(current && restaged.has(current) ? {
    status: 'exception', current_stage: current.stage, current_stage_source: 'carrier_map',
  } : {}) };
}

// JD's words for a parcel it stopped at the sender's request, "您的快件已拦截成功，正在退回寄件人" or "应寄件人的要求，快件将退回",
// and YTO's for one a branch sends back, "您的快件已被【…】安排退回，退回原因：…".
const STOPPED = /[拦攔]截成功[，,] ?正在退回|应寄件人的?要求[，,] ?快件将退回|已被【[^】]{1,60}】安排退回/;

/**
 * A provider's copy of a history in which JD or YTO stopped the parcel and sends it back. Both word their scans on the
 * way back as those on the way out ("您的快件已到达", and "请您及时取件" to the sender at a station), so the scans after
 * the stop read as the way back (`returnLegStage`), a missed round among them: the recipient no longer gets the parcel.
 */
export function withStoppedParcel(result: CarrierResult): CarrierResult {
  const events: CarrierEvent[] = Array.isArray(result.events) ? result.events : [];
  const stop = events.reduce((oldest, event, index) => (STOPPED.test(event.description ?? '') ? index : oldest), -1);
  if (stop < 1) return result;
  const read = events.map((event, index): CarrierEvent => {
    if (index >= stop || !event.stage || event.stage === 'pending') return event;
    const stage = returnLegStage(event.stage as Stage);
    return { ...event, provider_leg: 'return', ...(stage === event.stage ? {} : { stage, stage_source: 'carrier_map' }) };
  });
  const current = read.findIndex((event) => event.stage && event.stage !== 'pending');
  const stage = read[current]?.stage as Stage | undefined;
  return { ...result, events: read, ...(stage && stage !== events[current]!.stage ? {
    status: languageStageStatus(stage), current_stage: stage, current_stage_source: 'carrier_map',
  } : {}) };
}
