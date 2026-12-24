import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { plannedEvents, type PlannedEvent } from '../../core/result/planned.js';
import { languageStageStatus } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { DELIVERY, EMPTY_RETURN, scanStage } from './status.js';

export const provider = 'honour-lane-shipping';

const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** A time without an offset as its wall clock, or its day alone at midnight. */
const wallClock = (time: string) => time.endsWith(' 00:00:00') ? time.slice(0, 10) : time.replace(' ', 'T');
const clockOf = (value: unknown): string => typeof value === 'string' && CLOCK.test(value)
  && DateTime.fromSQL(value, { zone: 'utc' }).isValid ? value : '';
/** A bill made out "to order" names whoever holds it, not who receives the cargo. */
const TO_ORDER = /\bto (?:the )?order\b/i;

interface Delivery { consignee: string; town: string; country: string | null; expected: string; done: string }

/**
 * Who receives the cargo and where, and its delivery, planned and done. They
 * belong to the bill, so they are read when one bill covers one container.
 */
function deliveryOf(data: Record<string, unknown>, containers: readonly unknown[]): Delivery | null {
  const { allHblPlans: bills, cargoTrackingVos: cargo } = data;
  if (containers.length !== 1 || !Array.isArray(bills) || !Array.isArray(cargo) || bills.length !== 1 || cargo.length !== 1) return null;
  const [bill, tracking] = [bills[0] as unknown, cargo[0] as unknown];
  if (!isRecord(bill) || !isRecord(tracking)) return null;
  const consignee = cleanScalar(data.consignee, 160);
  const port = cleanScalar(bill.placeOfDestName, 8);
  return {
    consignee: TO_ORDER.test(consignee) ? '' : consignee,
    town: cleanScalar(data.placeOfDestName, 120),
    // The port's code starts with its country's.
    country: /^[A-Z]{2}[A-Z2-9]{3}$/.test(port) ? countryCode(port.slice(0, 2)) : null,
    expected: clockOf(tracking.estimatedDeliveryDate),
    done: clockOf(tracking.deliveredDate),
  };
}

export function parseTracking(body: string, container: string): CarrierResult {
  if (/cf-chl|_Incapsula_Resource|<title>\s*(?:Just a moment|Access Denied|Security Check)/i.test(body)) {
    throw new ChallengeError(provider, 'Honour Lane requires verification');
  }
  let response: unknown;
  try {
    response = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(provider, 'Honour Lane did not return tracking JSON');
  }
  if (!isRecord(response) || response.success !== true || response.type !== 'info' || response.msg !== 'success') {
    throw new SchemaError(provider, 'Honour Lane did not return a successful tracking response');
  }
  const { data } = response;
  if (data === null) throw new NotFoundError(provider);
  if (!isRecord(data) || !Array.isArray(data.containerTabVos) || !isRecord(data.containerStatusDetail)) {
    throw new SchemaError(provider, 'Honour Lane omitted the container tracking fields');
  }
  const matches = data.containerTabVos.filter(row => isRecord(row) && row.ctnNo === container);
  const rows: unknown = data.containerStatusDetail[container];
  if (matches.length !== 1 || !Array.isArray(rows)) {
    throw new IndeterminateError(provider, 'Honour Lane omitted a unique history for the requested container');
  }

  const planned: PlannedEvent[] = [];
  const events = (rows as unknown[]).flatMap(row => {
    if (!isRecord(row)) throw new SchemaError(provider, 'Honour Lane returned an invalid container milestone');
    const { statusTime, estStatusTime, statusName, statusCode, locationName } = row;
    if (statusTime === null) {
      // A milestone still ahead, with the time it is expected at.
      if (typeof estStatusTime === 'string' && CLOCK.test(estStatusTime) && typeof statusName === 'string') {
        planned.push({ local_time: wallClock(estStatusTime), description: statusName.trim(),
          ...(typeof locationName === 'string' && { location: locationName.trim() }) });
      }
      return [];
    }
    if (typeof statusTime !== 'string' || !CLOCK.test(statusTime)
        || !DateTime.fromSQL(statusTime, { zone: 'utc' }).isValid || typeof statusName !== 'string'
        || !statusName.trim() || typeof statusCode !== 'string' || !statusCode.trim()) {
      throw new SchemaError(provider, 'Honour Lane returned an invalid actual movement');
    }
    const description = statusName.trim();
    const location = typeof locationName === 'string' ? locationName.trim() : '';
    const stage = scanStage(statusCode);
    return [{
      local_time: wallClock(statusTime), description, provider_code: statusCode,
      ...(location && { location }), ...(stage && { stage, stage_source: 'carrier_map' }),
    }];
  });
  const delivery = deliveryOf(data, data.containerTabVos);
  // The history's own row for it has no time.
  if (delivery?.done && !events.some(event => event.stage === 'delivered')) {
    events.push({ local_time: wallClock(delivery.done), description: 'Delivered', provider_code: DELIVERY, stage: 'delivered', stage_source: 'carrier_map' });
  }
  events.sort((left, right) => right.local_time.localeCompare(left.local_time));

  const latest = events[0];
  if (!latest) throw new IndeterminateError(provider, 'Honour Lane listed the container without actual movements', { reason: 'listed' });
  const stage = events.find(event => event.stage)?.stage;
  const steps = plannedEvents(planned);
  // The cargo is out once the empty container is back.
  const waiting = stage !== 'delivered' && !events.some(event => event.provider_code === EMPTY_RETURN);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description, last_update_local: latest.local_time,
    ...(waiting && delivery?.expected && { expected_delivery: delivery.expected.slice(0, 10) }),
    ...(delivery?.consignee && { receiver_name: delivery.consignee }), ...(delivery?.town && { receiver_address: delivery.town }),
    ...(delivery?.country && { destination_country: delivery.country }),
    ...(waiting && steps.length > 0 && { planned_events: steps }), events,
  };
}
