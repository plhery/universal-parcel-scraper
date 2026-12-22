/**
 * United Cargo's tracking page, www.unitedcargo.com/en/us/track/awb/016-<serial>. The server renders it with the
 * waybill's record in its `__NEXT_DATA__`: `master_consignment_dtl` (the waybill, its airports, pieces, weight and
 * service, the milestones that belong to no flight and United's customs messages) and `itinerary_list`, one flight a
 * leg with that flight's milestones. Each milestone has a Cargo-IMP code, United's wording for it, the station's airport
 * code and its time twice, on the station's clock and in UTC. An unknown waybill gets an `error` instead.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withTieOrder } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, unitedStage } from './status.js';

export const PROVIDER = 'United Cargo';
export const UNITED_MAX_BYTES = 4 * 1024 * 1024;
const PREFIX = '016';
const MAX_ROWS = 600;
const QUARTER = 15 * 60_000;
/** Stages that end the trip only at the waybill's destination. */
const ARRIVAL_STAGES = new Set<Stage>(['ready_for_pickup', 'delivered']);
/** The code of a booking, which an office can make far from the goods. */
const BOOKING = 'BKD';

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const airport = (value: unknown): string => {
  const code = text(value, 10).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
};
const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);
const records = (value: unknown): Record<string, unknown>[] => {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS || !value.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list`);
  return value;
};

/** United's IATA prefix 016 and an eight-digit serial with its check digit, hyphenated as the page's address has it. */
export function normalizeUnitedWaybill(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  const [, serial = ''] = /^(?:016)?(\d{8})$/.exec(compact) ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, 'Enter a United Cargo air waybill beginning with 016');
  }
  return `${PREFIX}-${serial}`;
}

const utcMillis = (value: string): number =>
  (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? Date.parse(`${value.replace(' ', 'T')}Z`) : NaN);

/** The station's clock with the offset its UTC copy gives it; the clock alone when the two are no whole quarters apart. */
function clockOf(local: unknown, zulu: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const wall = text(local, 30), millis = utcMillis(wall);
  if (!Number.isFinite(millis)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const iso = wall.replace(' ', 'T');
  const minutes = (millis - utcMillis(text(zulu, 30))) / 60_000;
  if (!Number.isInteger(minutes * 60_000 / QUARTER) || minutes < -12 * 60 || minutes > 14 * 60) return { local_time: iso };
  const [hour, minute] = [Math.trunc(Math.abs(minutes) / 60), Math.abs(minutes) % 60].map((part) => String(part).padStart(2, '0'));
  const time = explicitOffsetTime(`${iso}${minutes < 0 ? '-' : '+'}${hour}:${minute}`);
  return time ? { time: time.iso } : { local_time: iso };
}

/** An event's clock in milliseconds: its instant, or the station's digits. */
const clockMillis = ({ time, local_time }: CarrierEvent): number => Date.parse(time ?? `${local_time}Z`);

interface Row { event: CarrierEvent; pieces: number; booking: boolean; customs: boolean; flights: string[] }

function readRow(fields: { code: unknown; wording: unknown; local: unknown; zulu: unknown; station: unknown; pieces: unknown }, flight: string, customs = false): Row {
  const code = text(fields.code, 10).toUpperCase();
  const wording = text(fields.wording);
  if (!wording) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete milestone`);
  const station = airport(fields.station);
  const staged = unitedStage(code, wording);
  return {
    event: {
      description: wording, ...clockOf(fields.local, fields.zulu),
      ...(code ? { provider_code: code } : {}),
      ...(station ? { location: station } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
    pieces: count(fields.pieces), booking: code === BOOKING, customs, flights: flight ? [flight] : [],
  };
}

function leaveUnstaged(event: CarrierEvent): void {
  delete event.stage;
  delete event.stage_source;
}

/** Every milestone and customs message of the waybill, oldest first, one for the flights of one booking or movement. */
function readRows(master: Record<string, unknown>, legs: readonly Record<string, unknown>[]): Row[] {
  const milestone = (row: Record<string, unknown>, flight: string): Row => readRow({ code: row.sts_code, wording: row.sts_description,
    local: row.sts_date_time_local, zulu: row.sts_date_time_zulu, station: row.station, pieces: row.pieces }, flight);
  // The record keeps a milestone that no longer holds, marked inactive.
  const active = (row: Record<string, unknown>): boolean => row.inactive !== 'Y';
  const customs = isRecord(master.master_consignment_customs_sts) ? master.master_consignment_customs_sts : {};
  const all = [
    ...records(master.mvt_sts_list).filter(active).map((row) => milestone(row, '')),
    ...legs.flatMap((leg) => {
      const flight = `${text(leg.aln_code, 4)}${text(leg.flight_number, 8)}`;
      return records(leg.itin_mvt_sts_list).filter(active).map((row) => milestone(row, flight));
    }),
    ...(customs.customs_displayed === 'Y' ? records(customs.customs_event) : []).map((row) => readRow({ code: row.awb_customs_sts_code,
      wording: row.awb_customs_sts_description, local: row.customs_date_time_local, zulu: row.customs_date_time_zulu,
      station: row.airport, pieces: row.pieces }, '', true)),
  ];
  const rows = new Map<string, Row>();
  // Each list is newest first, so milestones of one minute go in reverse.
  for (const row of all.reverse()) {
    const { provider_code, description, time, local_time, location } = row.event;
    const key = JSON.stringify([provider_code, description, time ?? local_time, location]);
    const held = rows.get(key);
    if (!held) {
      rows.set(key, row);
      continue;
    }
    held.pieces += row.pieces;
    for (const flight of row.flights) if (!held.flights.includes(flight)) held.flights.push(flight);
  }
  return [...rows.values()].sort((a, b) => clockMillis(a.event) - clockMillis(b.event));
}

/** The waybill's record in the page, or the error the page stands for. */
function readRecord(html: string): Record<string, unknown> {
  const data = load(html)('script#__NEXT_DATA__').text();
  if (!data) {
    if (/access denied|captcha|_abck|sec-if-cpt/i.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} answered with a page without its record`);
  }
  let page: unknown;
  try {
    page = JSON.parse(data);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid record`);
  }
  const props = isRecord(page) && isRecord(page.props) && isRecord(page.props.pageProps) ? page.props.pageProps : {};
  const tracking = isRecord(props.api) ? props.api.tracking : undefined;
  const record: unknown = Array.isArray(tracking) && tracking.length === 1 ? tracking[0] : undefined;
  if (!isRecord(record)) throw new SchemaError(PROVIDER, `${PROVIDER} omitted the air waybill`);
  return record;
}

/** The waybill's milestones, newest first, or the error the tracker's answer stands for. */
export function parseUnitedPage(html: string, raw: string): CarrierResult {
  const number = normalizeUnitedWaybill(raw);
  const record = readRecord(html);
  const master = record.master_consignment_dtl;
  if (!isRecord(master)) {
    if (/^Cargo ID unavailable for the given AWB/i.test(text(record.error, 300))) throw new NotFoundError(PROVIDER);
    if (record.error || record.error_code) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid air waybill`);
  }
  if (`${text(master.awb_prefix, 10)}-${text(master.awb_number, 20)}` !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another air waybill`);
  }
  const rows = readRows(master, records(record.itinerary_list));
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const origin = isRecord(master.origin) ? master.origin : {}, end = isRecord(master.destination) ? master.destination : {};
  const destination = airport(end.station_code);
  const stated = count(master.pieces);
  let place = airport(origin.station_code);
  let staged = false;
  let moved = false;
  let collected = 0;
  let delivery: Row | undefined;
  for (const row of rows) {
    const { event } = row;
    // A booking made at another office is not a place the goods were at; its time carries that office's offset.
    if (row.booking) {
      if (event.location !== place) delete event.location;
      if (moved) leaveUnstaged(event);
      else if (!staged) Object.assign(event, { stage: 'registered', stage_source: 'carrier_map' });
    } else {
      // A customs message names the port of entry, also while the goods are in the air or once they have gone on.
      if (!row.customs) place = event.location ?? place;
      else if (event.location !== place) delete event.location;
      moved ||= event.stage !== undefined && event.stage !== 'registered';
    }
    staged ||= event.stage !== undefined;
    if (event.stage && ARRIVAL_STAGES.has(event.stage as Stage) && destination && event.location && event.location !== destination) {
      event.stage = 'in_transit';
    }
    if (event.stage === 'delivered') {
      // The pieces of a split shipment can be collected apart: the last collection delivers it.
      collected += row.pieces;
      if (stated && row.pieces && collected < stated) event.stage = 'in_transit';
      else delivery = row;
    }
    if (row.flights.length) event.description = `${event.description} (${row.flights.join(', ')})`;
  }
  const events = rows.map(({ event }) => event).reverse();
  withTieOrder(events);

  // The papers can be handed over after the goods, which does not take the delivery back.
  const leading = delivery?.event ?? leadingScan(events, statusMap);
  const stage = leading?.stage as Stage | undefined;
  const shown = delivery?.event ?? events[0]!;
  const weight = master.weight_unit === 'K' && typeof master.total_booked_weight === 'number' ? master.total_booked_weight : 0;
  const service = isRecord(master.product) ? text(master.product.description, 80) : '';
  const country = countryCode(end.country_code);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: leading!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: shown.description!,
    ...(shown.provider_code ? { provider_code: shown.provider_code } : {}),
    last_update: shown.time ?? null,
    ...(shown.local_time ? { last_update_local: shown.local_time } : {}),
    expected_delivery: null,
    ...(delivery?.event.time ? { delivered_at: delivery.event.time } : {}),
    ...(service ? { service_name: service } : {}),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    ...(country ? { destination_country: country } : {}),
    events,
  };
}
