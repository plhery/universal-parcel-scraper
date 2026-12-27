import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, usZipState } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { muserStage } from './status.js';

export const PROVIDER = 'Muser International Logistics';
export const MUSER_MAX_BYTES = RTB56_MAX_BYTES;

// MS, fourteen digits and YD.
const NUMBER = /^MS\d{14}YD$/;
// A delivering network's scan leaves the place empty and follows its wording with its town and
// ZIP Code, past a run of spaces: three or more, or two before a town that ends in a ZIP Code.
const TRAILING_PLACE = /^(\S.*?)\s{3,}(\S.*)$/s;
const TRAILING_TOWN_ZIP = /^(\S.*?)\s{2,}(\S.*?\S[\s,]+\d{5}(?:-\d{4})?)$/s;
// The same scan with nothing between its wording, the town and the ZIP Code: "Arrival Mail Processing CenterSample Town30301-0000".
// After a space the words can go on, "Delivered To Agent", so such a scan stays whole.
const GLUED_TOWN_ZIP = /^(Arrival Mail Processing Center|Out for Delivery|Delivered)(\p{Lu}[^\d,]*\d{5}(?:-\d{4})?)$/u;
const TOWN_ZIP = /^(.*?[^\s\d,])[\s,]*(\d{5})(-\d{4})?$/;
const MAX_EVENTS = 100;
// The tracker's own word of the delivery, beside the delivering network's scan of it.
const OWN_DELIVERY = /^shipment delivered\.?$/i;

/** A Muser parcel number; anything else is not one its tracker is asked about. */
export function normalizeMuserNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Muser parcel numbers are MS, fourteen digits and YD');
  return number;
}

/** The wording of a delivering network's scan and the town and ZIP Code that follow it, past a run of spaces or right after it. */
function trailingPlace(text: string): { wording: string; place: string } | null {
  const trimmed = text.trim();
  const split = TRAILING_PLACE.exec(trimmed) ?? TRAILING_TOWN_ZIP.exec(trimmed) ?? GLUED_TOWN_ZIP.exec(trimmed);
  return split ? { wording: split[1]!, place: split[2]! } : null;
}

/** That town as the place, in the ZIP Code's state when the parcel goes to the United States, with the ZIP Code after it: "SAMPLE TOWN, GA, 30301". */
function townPlace(place: string, country: string | null): string {
  const town = TOWN_ZIP.exec(place);
  if (!town) return place;
  const state = country === 'US' ? usZipState(town[2]!) : null;
  return [town[1], ...(state ? [state] : []), `${town[2]}${town[3] ?? ''}`].join(', ');
}

/** A delivering network's scan with its town as the place. */
function placedScan(row: unknown, country: string | null): unknown {
  if (!isRecord(row) || rtb56Text(row, 'track_location', PROVIDER, 120)) return row;
  const text = (key: string) => typeof row[key] === 'string' ? row[key] : '';
  const place = (trailingPlace(text('track_description_en')) ?? trailingPlace(text('track_description')))?.place;
  if (!place) return row;
  const wording = (key: string) => {
    const own = trailingPlace(text(key));
    return own?.place === place ? own.wording : row[key];
  };
  return { ...row, track_location: townPlace(place, country),
    track_description_en: wording('track_description_en'), track_description: wording('track_description') };
}

/**
 * Whether a row's stated offset, always China's, is the one its clock is on. It is for the steps Muser enters itself,
 * which carry the tracker's code, at the destination too: it enters a parcel's steps at one hour of its day, those in
 * the United States with those in Hong Kong. The delivering network's scans have no code and are on their town's clock,
 * and so is the tracker's own word of the delivery, which copies theirs.
 */
function onChinasClock(row: Record<string, unknown>): boolean {
  return rtb56Text(row, 'track_code', PROVIDER, 16) !== ''
    && muserStage(rtb56Text(row, 'track_description_en', PROVIDER) || rtb56Text(row, 'track_description', PROVIDER))?.stage !== 'delivered';
}

/** The scans without the tracker's own word of a delivery that the delivering network's scan of the same moment tells with its town. */
function withoutDeliveryTwin(events: CarrierEvent[]): CarrierEvent[] {
  return events.filter((event) => !(OWN_DELIVERY.test(event.description ?? '') && !event.location
    && events.some((other) => other.stage === 'delivered' && other.location && other.local_time === event.local_time)));
}

/**
 * The reply of the tracker's `Service.ashx` lookup for one number: `data`
 * holds an entry per number, with the scans newest first, each a wall clock,
 * an offset, a place and English wording. Only the entry whose
 * `server_hawbcode` is the whole number asked is read. The merchant's order
 * reference and the proof of delivery are never read; `signatory_name` is who
 * took a delivered parcel.
 */
export function parseMuser(payload: unknown, raw: string): CarrierResult {
  const number = normalizeMuserNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const events = withoutDeliveryTwin(rtb56Scans(rows.map((row) => placedScan(row, country)), PROVIDER, muserStage, { offsets: onChinasClock }));
  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
