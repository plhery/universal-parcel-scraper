import { DateTime } from 'luxon';
import { IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayStands } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { usStateTimeZone, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { walmartRequestNumber } from './number.js';
import { walmartStage } from './status.js';

export const PROVIDER = 'Walmart';
const MAX_SCANS = 300;
const DAY = 'MM-dd-yyyy';
const CLOCK = 'MM-dd-yyyy h:mm a';
/** The scan at the facility the round starts from, in the destination's state like the round itself. */
const LOCAL_FACILITY = '200';
/** What only happens where the parcel goes. */
const AT_DESTINATION: ReadonlySet<string | undefined> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);
const ENDED: ReadonlySet<string | undefined> = new Set(['delivered', 'returned', 'exception', 'ready_for_pickup']);

type Row = Record<string, unknown>;

/** An optional text field; anything but a string is a changed reply. */
function text(row: Row, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Walmart returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A day of the reply, "11-24-2026", as "2026-11-24". */
function dayOf(row: Row, key: string): string | null {
  const written = text(row, key, 20);
  if (!written) return null;
  const day = DateTime.fromFormat(written, DAY, { zone: 'UTC' });
  if (!day.isValid) throw new SchemaError(PROVIDER, `Walmart returned an invalid ${key}`);
  return day.toISODate();
}

/** The scans of the days the reply lists, both newest first. */
function rowsOf(payload: Row): Row[] {
  const days = payload.trackingDetailList ?? [];
  if (!Array.isArray(days)) throw new SchemaError(PROVIDER, 'Walmart returned an invalid history');
  const rows = days.flatMap((day: unknown) => {
    if (!isRecord(day) || !Array.isArray(day.dateEventList)) throw new SchemaError(PROVIDER, 'Walmart returned an invalid day of scans');
    return day.dateEventList as unknown[];
  });
  if (rows.length > MAX_SCANS || !rows.every(isRecord)) throw new SchemaError(PROVIDER, 'Walmart returned an invalid list of scans');
  return rows;
}

/**
 * A scan. Its clock is that of the place it happened at, without a zone, and many scans name no place. The round is on the
 * clock of the state the parcel goes to, which the reply names, and so is the scan at the facility the round starts from.
 */
function eventOf(row: Row, destination: string): CarrierEvent {
  const description = text(row, 'message', 300) || text(row, 'status', 300);
  const day = dayOf(row, 'eventDate');
  if (!description || !day) throw new SchemaError(PROVIDER, 'Walmart returned a scan without its words or its day');
  const code = text(row, 'statusCode', 20);
  const staged = walmartStage(code, description);
  const [city, state] = [text(row, 'city', 80), text(row, 'state', 40)];
  const location = [city, state, usStateTimeZone(state) ? 'US' : ''].filter(Boolean).join(', ');

  const time = text(row, 'eventTime', 20);
  const written = `${text(row, 'eventDate', 20)} ${time}`;
  const wall = time ? DateTime.fromFormat(written, CLOCK, { zone: 'UTC', locale: 'en-US' }) : null;
  if (wall && !wall.isValid) throw new SchemaError(PROVIDER, 'Walmart returned an invalid scan time');
  const zone = !location && (code === LOCAL_FACILITY || AT_DESTINATION.has(staged?.stage)) ? usStateTimeZone(destination) : null;
  const placed = wall && zone ? zonedTime(written, CLOCK, zone, { locale: 'en-US' }) : null;
  return {
    ...(placed ? { time: placed.iso, time_zone: zone!, time_zone_basis: 'destination' } : {}),
    local_time: wall ? wall.toFormat("yyyy-MM-dd'T'HH:mm:ss") : day,
    description,
    ...(code ? { provider_code: code } : {}),
    ...(location ? { location } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** The recipient's state and ZIP code, and the shop: what the reply says of the parcel beside its scans. */
function partiesOf(payload: Row): Pick<CarrierResult, 'sender_name' | 'receiver_address' | 'destination_country'> {
  const [state, zip, seller] = [text(payload, 'destState', 40), text(payload, 'destZip', 16), text(payload, 'thirdPartySeller', 120)];
  const address = [state, zip].filter(Boolean).join(' ');
  return {
    ...(seller ? { sender_name: seller } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(usStateTimeZone(state) ? { destination_country: 'US' } : {}),
  };
}

export function parseWalmart(payload: unknown, raw: string): CarrierResult {
  const number = walmartRequestNumber(raw);
  if (!isRecord(payload) || typeof payload.trackingNumber !== 'string') throw new SchemaError(PROVIDER, 'Walmart returned a reply without a parcel');
  if (payload.trackingNumber !== number) throw new IndeterminateError(PROVIDER, 'Walmart answered for another parcel');
  const headline = text(payload, 'statusMessage', 200);
  // The headline alone tells a return or a cancellation: the reply of a parcel sent back can hold no scan and no `returned`.
  const settled: Stage | undefined = payload.returned === true || headline === 'Returned' ? 'returned'
    : payload.delivered === true ? 'delivered' : headline === 'Canceled' ? 'exception' : undefined;
  const parties = partiesOf(payload);

  const events = rowsOf(payload).map((row) => eventOf(row, text(payload, 'destState', 40)));
  if (!events.length) {
    const stage = settled ?? walmartStage('', headline)?.stage;
    if (!stage || !ENDED.has(stage)) throw new NoHistoryError(PROVIDER, 'Walmart lists the parcel but holds no scan', { reason: 'listed' });
    return { status: languageStageStatus(stage), current_stage: stage, current_stage_source: 'carrier_map', last_status_text: headline,
      last_update: null, expected_delivery: null, ...parties, summary_only: true, events: [] };
  }

  const newest = events[0]!;
  const staged = events.find(({ stage }) => stage);
  const stage = settled ?? staged?.stage as Stage | undefined;
  const planned = ENDED.has(stage) ? null : dayOf(payload, 'deliveryDate') ?? dayOf(payload, 'estDeliveryDate');
  const deliveredAt = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: settled ? 'carrier_map' : staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    last_update_local: newest.local_time!,
    expected_delivery: planned && dayStands(planned, events, (event) => event.local_time) ? planned : null,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(payload.sodRequired === true && !ENDED.has(stage) ? { signature_required: true as const } : {}),
    ...parties,
    events,
  };
}
