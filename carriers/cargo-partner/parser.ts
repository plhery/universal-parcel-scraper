/**
 * cargo-partner's tracker, SPOT Public Tracking. The page at public-tracking.cargo-partner.com asks
 * `backend/shipment/public-tracking` for its search, naming cargo-partner's SPOT tenant (`CP`) in an
 * `X-Spot-Frontend-Domain` header. The backend answers `status` OK with up to ten shipments
 * (`response`) whose SPOT ID, waybill, bill of lading, container or reference holds the search, in
 * whole or in part. Each shipment has its summary (`general`: the SPOT ID, the customer's reference,
 * a status code, the shipper's and consignee's countries and the route) and its milestones
 * (`milestones`: a type, a place, a UTC time, whether it was reached and who entered it).
 *
 * The reply echoes only the SPOT ID and the reference, so a shipment is read only when one of them is
 * the whole number asked for; any other shipment in the reply is someone else's and is dropped.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { CODES, statusMap, WORDINGS } from './status.js';

export const PROVIDER = 'cargo-partner';
// Ten shipments with their routes and milestones stay well under this.
export const CARGO_PARTNER_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 50;
const MAX_MILESTONES = 300;
// A SPOT ID (eight or nine digits), a waybill, bill of lading or container number, or a reference: 8 to 40 letters
// and digits with a digit. Shorter searches match other people's shipments in part and are not sent.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
// "2026-11-30T10:20:30.000Z": the backend's UTC instants.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;

const squeeze = (value: string) => value.toUpperCase().replace(/[\s.\-/]+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A cargo-partner search, upper case and without spaces, dashes, dots or slashes. */
export function normalizeCargoPartnerNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 8 to 40 letters and digits`);
  return number;
}

/** A milestone's stage: its type as statuses.json records it, else the shared rules, else nothing. */
function milestoneStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Whether a shipment's SPOT ID or reference is the whole number asked for. */
const bound = (row: Record<string, unknown>, number: string): boolean => {
  const general = row.general;
  if (!isRecord(general)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its summary`);
  return [general.spotID, general.reference].some((value) => (typeof value === 'string' || typeof value === 'number')
    && squeeze(String(value)) === number);
};

/** The reply for one search: the shipment whose SPOT ID or reference is the number, its milestones newest first. */
export function parseCargoPartnerReply(body: string, raw: string): CarrierResult {
  const number = normalizeCargoPartnerNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.status !== 'OK') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const rows = payload.response;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of shipments`);
  }
  if (!rows.length) throw new NotFoundError(PROVIDER);
  // The search matches in part and on numbers the reply does not echo: a shipment that is not the number's is not read.
  const matches = rows.filter((row) => bound(row, number));
  if (!matches.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with shipments that do not echo the number`);
  if (matches.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} holds several shipments under the number`);
  const row = matches[0]!;
  const general = row.general as Record<string, unknown>;
  const milestones = row.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of milestones`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const milestone of milestones) {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    // A milestone not reached yet is the plan, not a scan.
    if (milestone.reached === false) continue;
    const description = text(milestone.type, 200);
    if (!description) continue;
    const clock = text(milestone.createdDate, 40);
    const instant = INSTANT.test(clock) ? Date.parse(clock) : Number.NaN;
    if (!Number.isFinite(instant)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone time`);
    const time = new Date(instant).toISOString();
    const location = text(milestone.location, 160);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = milestoneStage(description);
    // Who entered the milestone (`user`) is not read.
    events.push({ time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first; milestones at the same time keep the reply's order.
  events.sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  // The shipment's status code is its state; a code that says nothing of the cargo leaves it to the milestones.
  const coded = typeof general.status === 'string' ? CODES.get(general.status) : undefined;
  const lead = coded ? undefined : leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  const source = coded ? 'carrier_map' : lead?.stage_source ?? 'carrier_map';
  // The page shows `consignee` as the consignee's country.
  const destination = countryCode(general.consignee);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
