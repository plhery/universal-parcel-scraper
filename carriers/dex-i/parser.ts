/**
 * DEX-I's tracker. The tracking page at dex-i.com posts a JSON array of up to ten numbers to
 * `api.dex-i.com/api/f/logistics-management/tracking/list`, which answers an array with a row per number it
 * holds: the number (`trackingNumber`), its status and place (`displayStatus`, `location`), four progress
 * flags (`isPickup`, `isInTransit`, `isDelivered`, `isSign`), the shipping method's name
 * (`displayShippingMethodName`) and the scans (`trackingItemList`: `actionTime`, `displayStatus`, `location`,
 * `receivedBy`), newest first. A number it does not hold gets no row, so an unknown one alone
 * gets an empty array.
 *
 * The page shows a scan's time as it comes, so a time without an offset is a wall clock. The live replies
 * state UTC with `Z`. Scans carry DEX-I's own Chinese wordings, staged by its map in `status.ts`.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dexIStage, statusMap } from './status.js';

export const PROVIDER = 'DEX-I';
export const DEX_I_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A DEX-I number, upper case and without spaces, as the tracking page sends it. */
export function normalizeDexINumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset or is epoch milliseconds, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The row for one number: its scans newest first, staged by DEX-I's map or the shared wording rules, and whether it is signed for. */
export function parseDexIReply(body: string, raw: string): CarrierResult {
  const number = normalizeDexINumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  if (!reply.length) throw new NotFoundError(PROVIDER);
  const row = reply.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && typeof candidate.trackingNumber === 'string' && candidate.trackingNumber.trim().toUpperCase() === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const scans = row.trackingItemList ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let signer = '';
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.displayStatus, 300);
    if (!description) continue;
    signer ||= text(scan.receivedBy, 120);
    const when = readClock(scan.actionTime);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.location, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = dexIStage(description);
    const worded = mapped ? { stage: mapped, source: 'carrier_map' as const } : classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, by instant or wall clock as each scan gives it; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // The page's last progress flag: signed for.
  const signed = row.isSign === true;
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = signed ? 'delivered' : lead?.stage as Stage | undefined;
  const service = text(row.displayShippingMethodName, 80);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: signed ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    events,
  };
}
