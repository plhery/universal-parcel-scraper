/**
 * ZipasGo's tracker. The tracking page at zipasgo.com asks `/api/customer/tracking?trackingId={number}`, an API
 * Platform collection that echoes the number in its `view` and lists the matching packages in `member`: each with
 * its number, the partner carrier's number and tracking link (`carrierNumber`, `carrierTrackingUrl`) and its events
 * (`description`, `date`, `location`, `carrier`). The page reads an empty list as a number it does not hold, and a
 * package without events as one with no events registered yet.
 *
 * The page shows an event's date as the clock of its instant in UTC and says the time is the event's local time, so
 * the service writes the local clock as UTC. The adapter keeps that clock as a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ZipasGo';
export const ZIPASGO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const MAX_PACKAGES = 50;
// ZipasGo publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// A partner carrier's number.
const ONWARD = /^[A-Z0-9]{4,40}$/;
// "2026-03-14T10:32:05+00:00", seconds, fractions and the offset optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/** ZipasGo's events are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/gu, '');

/** A ZipasGo number, upper case and without spaces. */
export function normalizeZipasgoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** An event's clock as the page shows it: the UTC clock of its instant, or the written clock without an offset. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event date`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event date`);
  }
  const written = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return written;
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return new Date(`${written}${offset}`).toISOString().slice(0, 19);
}

/** The number the collection says it was asked for, when its `view` names one. */
function askedFor(reply: Record<string, unknown>): string | undefined {
  const id = isRecord(reply.view) ? text(reply.view['@id'], 300) : '';
  const query = id.includes('?') ? new URLSearchParams(id.slice(id.indexOf('?') + 1)).get('trackingId') : null;
  return query === null ? undefined : squeeze(query);
}

/** The package for the number, its events newest first and staged by the shared wording rules. */
export function parseZipasgoReply(body: string, raw: string): CarrierResult {
  const number = normalizeZipasgoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.member) || reply.member.length > MAX_PACKAGES) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const asked = askedFor(reply);
  if (asked !== undefined && asked !== squeeze(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (!reply.member.length) throw new NotFoundError(PROVIDER);
  if (!reply.member.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
  // The search may match more than the number: the package must carry the whole number as its own or its partner's.
  const packages = reply.member as Record<string, unknown>[];
  const pkg = packages.find((entry) => squeeze(text(entry.number, 64)) === squeeze(number))
    ?? packages.find((entry) => squeeze(text(entry.carrierNumber, 64)) === squeeze(number));
  if (!pkg) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const scans = pkg.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);
  const partner = text(pkg.carrierNumber, 64).toUpperCase().replace(/\s+/gu, '');
  const onward = ONWARD.test(partner) && partner !== number ? partner : undefined;

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const description = text(scan.description, 300);
    if (!description) continue;
    const local_time = wallClock(scan.date);
    const location = text(scan.location, 160);
    const key = JSON.stringify([local_time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', ...(onward ? { deliveryTrackingNumber: onward } : {}) });
  }

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(onward ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
