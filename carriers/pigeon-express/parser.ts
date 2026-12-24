/**
 * Pigeon Express's tracker. The tracking page at track.pigeonexpress.com posts `{"tracking_code": …}` to `/track`,
 * which answers `success` and a result per code: the code as asked (`trackingCode`), `found`, the shipment (`data`)
 * and a message. A code it does not hold gets `found: false` and "Пратката не е намерена", "shipment not found".
 * The shipment carries its reference (`tracking_number`), its expected delivery date ("25.07.2026") and its
 * `history`, oldest first: each event's `status_code`, its name (`status_name`, else `operation`), `date`
 * ("2026-07-20 14:32"), `location` and office, and the shipment it continues under after a redirect or a return.
 * The page writes `total_weight` in kilograms, and the office's address under its name.
 *
 * An event's date has no zone and the page shows it unchanged, so it is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { pigeonCodeStage, statusMap } from './status.js';

export const PROVIDER = 'Pigeon Express';
export const PIGEON_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// A shipment's reference number has twelve digits and a package's barcode adds a dash and its index; the tracker's
// own example has ten digits, so 6 to 20 digits, with a package index or not.
const NUMBER = /^\d{6,20}(?:-\d{1,3})?$/;
// "2026-07-20 14:32" or "20.07.2026 14:32", seconds optional.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DOTTED_CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const DOTTED_DATE = /^(\d{2})\.(\d{2})\.(\d{4})$/;
// "Пратката не е намерена": shipment not found.
const NOT_FOUND = /пратката не е намерена/iu;
// The statuses after which the page hides the expected delivery date.
const NO_EXPECTED_DATE = new Set(['shipment_delivered_to_recipient', 'shipment_cancelled', 'shipment_returned', 'shipment_lost',
  'shipment_untracked', 'shipment_locker_time_expired']);
// The page's names for an event the tracker names only DELIVERY, with the shipment it continues under.
const LINKED_NAMES: Readonly<Record<string, string>> = {
  shipment_redirected: 'Пренасочена',
  shipment_returned: 'Върната',
  returned_to_sender: 'Върната към подател',
};

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const base = (number: string) => number.split('-')[0]!;

/** A Pigeon Express number without spaces: a shipment's reference, or a package's with its index. */
export function normalizePigeonNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 20 digits, with a package index or not`);
  return number;
}

/** A real date and time, as `YYYY-MM-DDTHH:MM:SS`, or null. */
function wall(year: string, month: string, day: string, hour: string, minute: string, second?: string): string | null {
  const check = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute));
  if (check.getUTCMonth() !== +month - 1 || check.getUTCDate() !== +day || check.getUTCHours() !== +hour || +minute > 59) return null;
  return `${year}-${month}-${day}T${hour}:${minute}:${second ?? '00'}`;
}

/** An event's wall clock. */
function eventClock(value: unknown): string {
  const raw = text(value, 40);
  const iso = ISO_CLOCK.exec(raw);
  const dotted = iso ? null : DOTTED_CLOCK.exec(raw);
  const clock = iso ? wall(iso[1]!, iso[2]!, iso[3]!, iso[4]!, iso[5]!, iso[6])
    : dotted ? wall(dotted[3]!, dotted[2]!, dotted[1]!, dotted[4]!, dotted[5]!, dotted[6]) : null;
  if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event date`);
  return clock;
}

/** The expected delivery date, as the page reads "25.07.2026" or an ISO date, or null. */
function expectedDate(value: unknown): string | null {
  const raw = text(value, 40);
  const dotted = DOTTED_DATE.exec(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(raw);
  const [year, month, day] = dotted ? [dotted[3]!, dotted[2]!, dotted[1]!] : iso ? [iso[1]!, iso[2]!, iso[3]!] : [];
  return year && wall(year, month!, day!, '00', '00') ? `${year}-${month}-${day}` : null;
}

/** An event's name as the page shows it: the part before a colon, which would name a linked shipment. */
function eventName(event: Record<string, unknown>, code: string): string {
  const name = (text(event.status_name, 300) || text(event.operation, 300)).split(':')[0]!.trim();
  return name === 'DELIVERY' && text(event.linked_ref, 40) && LINKED_NAMES[code] ? LINKED_NAMES[code] : name;
}

/** The shipment for the number: its events newest first, staged by their status codes, else their names. */
export function parsePigeonReply(body: string, raw: string): CarrierResult {
  const number = normalizePigeonNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.results)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of results`);
  const result: unknown = (reply.results as unknown[]).find((entry) => isRecord(entry) && text(entry.trackingCode, 64).replace(/\s+/gu, '') === number);
  if (!isRecord(result)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (result.found !== true || result.data === null || result.data === undefined) {
    // Only the tracker's own words for an unknown shipment make it one; another message is a refusal.
    if (result.found === false && (!text(result.message, 300) || NOT_FOUND.test(text(result.message, 300)))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the shipment`);
  }
  const data = result.data;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const reference = text(data.tracking_number, 64).replace(/\s+/gu, '');
  if (reference && base(reference) !== base(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const history: unknown = data.history ?? [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  // The page reverses the history, oldest first, to show it newest first; the sort keeps that order for a shared minute.
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const offices = new Map<CarrierEvent, string>();
  for (const event of [...(history as unknown[])].reverse()) {
    if (!isRecord(event)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const code = text(event.status_code, 80);
    const description = eventName(event, code);
    if (!description) continue;
    const local_time = eventClock(event.date);
    const location = text(event.location, 160) || text(event.office, 160);
    const key = JSON.stringify([local_time, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const coded = code ? pigeonCodeStage(code) : undefined;
    const worded = coded ? undefined : classifyWording(description, 'in_transit');
    const staged = coded ? { stage: coded, stage_source: 'carrier_map' } : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {};
    const kept: CarrierEvent = { local_time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}), ...staged };
    events.push(kept);
    const office = text(event.office, 160);
    if (office) offices.set(kept, [office, text(event.office_address, 300)].filter(Boolean).join('\n'));
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  // A shipment's own status code comes only with a sender's edit link; the newest event's sets it otherwise.
  const own = text(data.status_code, 80);
  const ownStage = own ? pigeonCodeStage(own) : undefined;
  const lead = ownStage ? undefined : leadingScan(events, statusMap);
  const stage = ownStage ?? (lead?.stage as Stage | undefined);
  const current = own || latest.provider_code || '';
  // The office it waits at, or was collected from.
  const waiting = stage === 'ready_for_pickup' || (stage === 'delivered' && lastMovement(events) === 'ready_for_pickup')
    ? events.find((event) => event.stage === 'ready_for_pickup') : undefined;
  const office = waiting && offices.get(waiting);
  const weight = Number(text(data.total_weight, 20));
  const expected = NO_EXPECTED_DATE.has(current) || events.some((event) => event.provider_code === 'shipment_delivered_to_recipient')
    ? null : expectedDate(data.expected_delivery_date);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: ownStage ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: expected,
    ...(office ? { pickup_point: office } : {}),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    events,
  };
}
