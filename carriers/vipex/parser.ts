/**
 * VIPex's tracker, `GET app.vipexparcels.com/v1/public/tracking/<code>`. Its tracking page's script reads the parcel
 * from `data` (or the reply itself): the code (`trackingCode`), a status (`status.label`), the sending and destination
 * offices, the times it was registered (`processingTime`), sent (`sentTime`) and reached the destination office
 * (`reachedDestinationAt`), and a history (`timeline`, each `label` and `occurredAt`). A code it holds nothing for
 * gets HTTP 404 with the message "Parcel not found for the supplied tracking code".
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, vipexStage } from './status.js';

export const PROVIDER = 'VIPex';
// A parcel's reply is a few kilobytes.
export const VIPEX_MAX_BYTES = 256 * 1024;
const MAX_SCANS = 200;
// The code printed on the sending receipt, of no published shape: letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,32}$/;
const NOT_FOUND = /parcel not found/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
// The journey the page draws from the parcel's own times, in its words.
const MILESTONES = [['processingTime', 'Registered'], ['sentTime', 'Sent'], ['reachedDestinationAt', 'Reached destination office']] as const;

// Of a receiver, the page shows the first name and the initials of the others, or two letters of a name of one word.
const masked = (part: string, shown: number) => [...part].slice(0, shown).join('') + '*'.repeat(Math.max(0, [...part].length - shown));
const pageName = (name: string) => {
  const [first = '', ...others] = name.split(/\s+/);
  return others.length ? [first, ...others.map((part) => masked(part, 1))].join(' ') : masked(first, 2);
};

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/** A VIPex code, upper case and without spaces or hyphens. */
export function normalizeVipexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 4 to 32 letters and digits`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The tracker's answer for a code it does not hold, read from its 404 reply. */
export function parseVipexMissing(body: string): never {
  const reply = json(body);
  const error = isRecord(reply) && isRecord(reply.error) ? reply.error : null;
  if (error && NOT_FOUND.test(clean(error.message, 200))) throw new NotFoundError(PROVIDER);
  // "Route not found", or anything else, is a moved service rather than a missing parcel.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
}

/** An instant the API states with its offset; null when the field is empty. */
function instant(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = explicitOffsetTime(value);
  if (!parsed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  return parsed.iso;
}

function scan(description: string, time: string): CarrierEvent {
  const staged = vipexStage(description);
  return { time, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/** The parcel's history, newest first: its timeline, or the times the page draws its journey from when it has none. */
function history(parcel: Record<string, unknown>): CarrierEvent[] {
  const rows = parcel.timeline ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = clean(row.label, 200);
    const time = instant(row.occurredAt);
    if (!description || !time) continue;
    const key = JSON.stringify([time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(scan(description, time));
  }
  if (!events.length) {
    for (const [field, label] of MILESTONES) {
      const time = instant(parcel[field]);
      if (time) events.push(scan(label, time));
    }
  }
  return events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
}

/** The parcel the tracker returned for the code, bound to that code. */
export function parseVipexReply(body: string, raw: string): CarrierResult {
  const number = normalizeVipexNumber(raw);
  const reply = json(body);
  const parcel = isRecord(reply) && isRecord(reply.data) ? reply.data : reply;
  if (!isRecord(parcel) || typeof parcel.trackingCode !== 'string' || !parcel.trackingCode) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  }
  if (squeeze(clean(parcel.trackingCode, 64)) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another code`);

  const events = history(parcel);
  const label = isRecord(parcel.status) ? clean(parcel.status.label, 120) : '';
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without dated steps`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  // The parcel's own status says where it stands; the newest staged step stands in when its label is not mapped.
  const labelled = label ? vipexStage(label) : null;
  const stage = (labelled?.stage ?? lead?.stage) as Stage | undefined;
  const source = labelled ? labelled.source : lead?.stage_source ?? 'carrier_map';
  const destination = clean(parcel.destinationBranch, 120);
  const receiver = isRecord(parcel.receiver) ? pageName(clean(parcel.receiver.name, 120)) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: label || latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    // A parcel that reached its destination office waits there for collection.
    ...(destination && parcel.reachedDestinationAt ? { pickup_point: destination } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    events,
  };
}
