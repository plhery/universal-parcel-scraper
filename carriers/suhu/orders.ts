import { DateTime } from 'luxon';
import { SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/**
 * The order system some Chinese forwarders' sites answer from (Suhu's and AsiaFly's): an order with its number
 * (`orderNo`), its destination's code (`destinationCountry`) and its scans (`trackResponses`), newest first, each a wall
 * clock (`Date`), a place (`Position`), a wording (`Content`) and a code (`TrackCode`).
 */
export interface OrderSite {
  readonly provider: string;
  /** The shape of the site's scan codes; a code of another shape is dropped. */
  readonly code: RegExp;
  readonly stage: (code: string | null, wording: string) => ClassifiedWording | null;
}

// "2026/3/12 9:05:07": a wall clock without a zone.
const CLOCK = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A scan's date and second as one wall time. The reply gives no zone. */
function wallClock(text: string, provider: string): string {
  const match = CLOCK.exec(text);
  // UTC only checks the calendar fields; no offset is assigned.
  const parsed = match ? DateTime.fromObject({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4]), minute: Number(match[5]), second: Number(match[6]) }, { zone: 'UTC' }) : null;
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!match || !parsed?.isValid || parsed.year < 2015 || parsed.toFormat('yyyy/M/d H:mm:ss') !== text) {
    throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  }
  return parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** The order's scans, newest first, each once on its wall clock; none for an order without a scan. */
export function orderScans(order: Readonly<Record<string, unknown>>, { provider, code: shape, stage }: OrderSite): CarrierEvent[] {
  const rows = order.trackResponses;
  if (rows != null && !Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned invalid scans`);
  if (Array.isArray(rows) && rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned too many scans`);
  const scans: { local: string; event: CarrierEvent }[] = [];
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const local = wallClock(clean(row.Date, 40), provider);
    const description = clean(row.Content, 200);
    if (!description) throw new SchemaError(provider, `${provider} returned a scan without wording`);
    const given = cleanScalar(row.TrackCode);
    const code = shape.test(given) ? given : null;
    const location = clean(row.Position, 120);
    // The same scan can be listed twice.
    const identity = JSON.stringify([local, given, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const staged = stage(code, description);
    scans.push({ local, event: {
      local_time: local,
      ...(location ? { location } : {}),
      description,
      ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  // The carrier lists scans newest first, including across local clock changes.
  // Reverse an oldest-first reply only if even the full UTC offset range cannot reverse its endpoints.
  if (scans.length && Date.parse(scans.at(-1)!.local + 'Z') - Date.parse(scans[0]!.local + 'Z') > 26 * 3_600_000) scans.reverse();
  return scans.map(({ event }) => event);
}

/** The answer an order with scans gives: the newest scan's state, the destination and the history. */
export function orderResult(order: Readonly<Record<string, unknown>>, events: readonly CarrierEvent[]): CarrierResult {
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const country = countryCode(cleanScalar(order.destinationCountry));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    ...(country ? { destination_country: country } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
