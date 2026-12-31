import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { namedCourier, roundCourierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isYtoOverseasCode, YTO_AT_TRANSIT_WAREHOUSE, YTO_AT_WAREHOUSE, YTO_MOVING_ON, YTO_MOVING_ON_CLAUSE, YTO_RETURNED, YTO_ROUND_BACK, YTO_SIGNED_BACK, ytoCodeLabel, ytoScan, ytoStatus } from './status.js';
import { ytoAtTransitWarehouse, ytoAtWarehouse, ytoCollectedAt, ytoDescribedPlace, ytoOverseasLabel, ytoOverseasPair, ytoPickupPoint, ytoRelayedWording, ytoSentOnClause,
  ytoSigner, ytoStationDelivers } from './wording.js';

const PROVIDER = 'YTO Express';
// The domestic client's /ec/apollo/checkWaybillNo rules. Keep them local so a
// lookup does not require a separate configuration request.
const NUMBER = /^(?:[68]\d{17}|(?:DD|G8|99|70|71|78|79)\d{16}|M\d{14}|YT\d{13}|YT[DG]\d{12}|(?:DD|DB|JY)\d{10}|[25678GVMBCDFHZ]\d{11}|DD\d{8}|YT[HZ]\d{12}|GD6\d{9})$/;
const ZONE = 'Asia/Shanghai';
// How many scans the feed gives a visitor who is not logged in: the newest ones of a history that can be longer.
const GUEST_SCANS = 2;

export function normalizeYtoNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YTO requires a domestic waybill number');
  return number;
}

/**
 * `chinese` keeps YTO's own Chinese label of each scan, for a reader of Chinese; the English otherwise
 * stands in for the labels the map knows.
 */
export function parseYto(payload: unknown, trackingNumber: string, chinese = false): CarrierResult {
  const number = normalizeYtoNumber(trackingNumber);
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'YTO returned an invalid shipment list');
  if (!payload.length) throw new IndeterminateError(PROVIDER, 'YTO returned no shipment details');
  if (payload.length !== 1 || !isRecord(payload[0]) || returnedTrackingNumber(payload[0].waybillNo) !== number) {
    throw new SchemaError(PROVIDER, 'YTO returned missing or ambiguous shipment identity');
  }
  const item = payload[0];
  // The feed echoes any well-shaped number without a history, a waybill not scanned yet as one
  // it never issued, and so do archived waybills: no history, which proves no parcel absence.
  if (item.waybillProcessInfo === undefined) throw new NoHistoryError(PROVIDER, 'YTO returned no shipment history');
  if (!Array.isArray(item.waybillProcessInfo) || item.waybillProcessInfo.length > 1000) throw new SchemaError(PROVIDER);
  if (!item.waybillProcessInfo.length) throw new NoHistoryError(PROVIDER, 'YTO returned no shipment history');

  const events: CarrierEvent[] = [];
  const history: unknown[] = item.waybillProcessInfo;
  let returning = false;
  let signer = '', pickup = '';
  // The official client uses the first row as current. Read oldest first to
  // preserve a return leg when later scans use ordinary movement/signature codes.
  for (const raw of [...history].reverse()) {
    if (!isRecord(raw) || returnedTrackingNumber(raw.waybillNo) !== number) {
      throw new SchemaError(PROVIDER, 'YTO returned mixed or incomplete shipment history');
    }
    const code = clean(raw.opCode, 32);
    const ext = isRecord(raw.extTrack) ? raw.extTrack : {};
    const details = clean(raw.description, 1000);
    const overseas = isYtoOverseasCode(code);
    // The feed can send a scan's code and description without its label and place.
    const label = clean(raw.opName, 200) || (ytoCodeLabel(code, ext.signType) ?? '') || (overseas ? ytoOverseasLabel(details) : '');
    if (!code || !label) throw new SchemaError(PROVIDER, 'YTO returned a scan with no operation');
    const returnType = clean(raw.ioTypeName, 32);
    if (code === '835' || /^退回(?:[一二三四五六七八九十\d]+次)?$/.test(returnType)
      || YTO_SIGNED_BACK.test(details)) returning = true;
    const mapped = ytoStatus(code, ext.signType);
    // The station's code also marks a warehouse checking in the parcel it is addressed to, or a transit warehouse it was brought to.
    const checkedIn = mapped?.stage !== 'ready_for_pickup' || returning ? ''
      : ytoAtTransitWarehouse(details) ? YTO_AT_TRANSIT_WAREHOUSE : ytoAtWarehouse(details) ? YTO_AT_WAREHOUSE : '';
    // And a signature can be a forwarder's warehouse done with that check-in, which sends the parcel on; either code, the parcel leaving for it.
    const arrived = !returning && (mapped?.stage === 'delivered' || mapped?.stage === 'ready_for_pickup');
    const sentOn = !arrived ? '' : YTO_MOVING_ON.test(details) ? YTO_MOVING_ON_CLAUSE : mapped.stage === 'delivered' ? ytoSentOnClause(details) : '';
    // A parcel taken back out of the station can be on the station's own round to the door.
    const round = mapped?.stage === 'in_transit' && !returning && ytoStationDelivers(details);
    const stage = checkedIn || sentOn ? 'in_transit' : round ? 'out_for_delivery' : returning && mapped ? returnLegStage(mapped.stage) : mapped?.stage;
    // A parcel that moves on leaves its point, and a signature before that is an earlier leg's.
    if (stage === 'accepted' || stage === 'in_transit' || stage === 'out_for_delivery') signer = pickup = '';
    if (stage === 'delivered') {
      signer = ytoSigner(details) || signer;
      // The wait's own scan can give the address, which this one never does.
      if (!pickup.includes('\n')) pickup = ytoCollectedAt(details) || pickup;
    }
    if (stage === 'ready_for_pickup') pickup = ytoPickupPoint(details) || pickup;
    const shown = sentOn || label;
    const wording = chinese ? shown : checkedIn || (ytoScan(shown)?.wording ?? shown);
    const description = returning && mapped?.stage === 'delivered' ? YTO_RETURNED
      : returning && mapped?.stage === 'out_for_delivery' ? YTO_ROUND_BACK
        : returning && mapped?.stage === 'ready_for_pickup' ? 'In a parcel locker or station on its way back' : wording;
    const clock = clean(raw.opTime, 64);
    const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(clock)
      ? zonedTime(clock, 'yyyy-MM-dd HH:mm:ss', ZONE) : null;
    const location = clean(raw.opOrgName, 200) || ytoDescribedPlace(details, overseas);
    // opName is the short operation label, shown with the courier of a round. The website's expanded
    // description, which also names who signed and where the parcel waits, is kept whole beside it.
    const named = mapped?.stage === 'out_for_delivery' ? namedCourier(details) : {};
    const courier = [named.name, named.phone].filter(Boolean).join(', ');
    const whole = overseas && ytoOverseasPair(details) ? '' : ytoRelayedWording(details);
    const event: CarrierEvent = { description: courier ? `${description} (${courier})` : description, provider_code: code,
      ...(whole && whole !== description ? { original_description: whole } : {}),
      ...(parsed ? { time: parsed.iso } : clock ? { provider_time_text: clock } : {}),
      ...(location ? { location } : {}), ...(stage ? { stage } : {}),
      ...(returning ? { provider_leg: 'return' } : {}) };
    events.push(event);
  }
  events.reverse();
  // Remove repeated rows from newest first so an old duplicate cannot move
  // the current scan behind a different status, especially with unresolved clocks.
  const seen = new Set<string>();
  const unique = events.filter(event => {
    const key = JSON.stringify({ ...event, original_description: undefined });
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const latest = unique[0]!;
  const rawLatest = item.waybillProcessInfo[0] as Record<string, unknown>;
  const mapped = ytoStatus(latest.provider_code!, isRecord(rawLatest.extTrack) ? rawLatest.extTrack.signType : undefined);
  const back = latest.provider_leg === 'return';
  // A forwarder's warehouse signed for it: YTO's code says delivered, the scan's stage that it goes on.
  const sentOn = mapped?.stage === 'delivered' && latest.stage === 'in_transit';
  const round = latest.stage === 'out_for_delivery';
  return { status: back ? 'exception' : sentOn ? 'in_transit' : round ? 'out_for_delivery' : mapped?.status ?? 'unknown',
    ...(latest.stage ? { current_stage: latest.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, timezone: ZONE,
    ...(latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(signer && latest.stage === 'delivered' ? { signed_by: signer } : {}),
    ...(pickup && (latest.stage === 'ready_for_pickup' || latest.stage === 'delivered') ? { pickup_point: pickup } : {}),
    ...roundCourierFields(unique),
    events: unique.slice(0, 100), ...(history.length === GUEST_SCANS ? { history_truncated: true } : {}) };
}
