/**
 * Xpedist's tracker. The tracking page at xpedist.ro/awb asks `/api/awb/orderStatus` for the AWB it
 * holds, which answers HTTP 200 with the order: its number (`awbNumber`), its status code (`status`),
 * its steps (`timeline`: `id`, `status`, `timestamp`, `location`) and objects for the package, the
 * sender and the recipient. A number it does not hold gets HTTP 404 with a `message`.
 *
 * The page reads a step's `timestamp` without an offset as UTC and shows it on Bucharest's clock, so a
 * step's time is an instant.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Xpedist';
// An order's reply is a few kilobytes.
export const XPEDIST_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 200;
// The current layout: XPD and nine Crockford base-32 characters.
const CURRENT = /^XPD[0-9A-HJKMNP-TV-Z]{9}$/;
// The legacy layout: XPD and the base64 of the order's number, 1 to 10 digits without a leading zero.
const ORDER_ID = /^[1-9]\d{0,9}$/;
// "2026-03-14 10:32:05", seconds and fractions optional, read as UTC as the page reads it.
const UTC_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;
// An ISO time with its offset.
const OFFSET_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenges\.cloudflare\.com/i;
// Codes of a courier's work on the order, after which a new pending step waits for another courier.
const COURIER_WORK: ReadonlySet<string> = new Set(['confirmed', 'in_transit', 'picked_up', 'absent', 'retur']);
// "N/A" and a template's empty value, which the page doesn't show either.
const NOTHING = /^N\/A$|null|undefined/i;
const SERVICES: Readonly<Record<string, string>> = {
  standard: 'Standard', express: 'Express', instantRetur: 'Retur Instant', weekend: 'Weekend', concierge: 'Concierge',
  'ultra-fast': 'Livrare ultra rapidă', nightdelivery: 'Livrare de noapte',
};

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A value of the package, the sender or the recipient, as the page shows it. */
const shown = (row: Record<string, unknown>, key: string, max = 200) => {
  const value = text(row[key], max);
  return NOTHING.test(value) ? '' : value;
};
/** The recipient's name, with a firm's own after its contact. */
const partyName = (party: Record<string, unknown>) =>
  [...new Set([shown(party, 'name'), party.type === 'company' ? shown(party, 'companyName') : ''])].filter(Boolean).join(', ');

function base64Digits(code: string): string | null {
  let decoded: string;
  try {
    decoded = atob(code);
  } catch {
    return null;
  }
  return ORDER_ID.test(decoded) && btoa(decoded) === code ? decoded : null;
}

/** The legacy code with its letters' case put back, group by group, when only one reading decodes to digits. */
function repairCase(code: string): string | null {
  let repaired = '';
  for (let start = 0; start < code.length; start += 4) {
    const group = [...code.slice(start, start + 4)];
    const letters = group.flatMap((char, index) => (/[a-z]/i.test(char) ? [index] : []));
    const readings = new Set<string>();
    for (let mask = 0; mask < 1 << letters.length; mask += 1) {
      const variant = [...group];
      letters.forEach((index, bit) => {
        variant[index] = mask & (1 << bit) ? variant[index]!.toUpperCase() : variant[index]!.toLowerCase();
      });
      const candidate = variant.join('');
      let decoded: string;
      try {
        decoded = atob(candidate);
      } catch {
        continue;
      }
      if (/^\d+$/.test(decoded) && btoa(decoded) === candidate) readings.add(candidate);
    }
    if (readings.size !== 1) return null;
    repaired += [...readings][0]!;
  }
  return repaired;
}

/**
 * An Xpedist AWB as the tracking page sends it: XPD and nine Crockford base-32 characters, upper case,
 * O read as 0 and I or L as 1; or a legacy code, XPD and the base64 of the order's number, padded, its
 * letters' case put back as the page does when a copy lost it. Spaces do not count.
 */
export function normalizeXpedistNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  const upper = typed.toUpperCase();
  if (/^XPD[0-9A-Z]{9}$/.test(upper)) {
    const current = `XPD${upper.slice(3).replace(/O/g, '0').replace(/[IL]/g, '1')}`;
    if (CURRENT.test(current)) return current;
  }
  const body = typed.slice(3);
  const bare = body.replace(/=+$/, '');
  if (/^xpd/i.test(typed) && /^[A-Za-z0-9]+={0,2}$/.test(body) && bare.length % 4 !== 1) {
    const padded = bare + '='.repeat((4 - (bare.length % 4)) % 4);
    const legacy = base64Digits(padded) ? padded : repairCase(padded);
    if (legacy && base64Digits(legacy)) return `XPD${legacy}`;
  }
  throw new InvalidInputError(PROVIDER, `${PROVIDER} AWBs are XPD and nine letters and digits`);
}

/** A step's instant: a clock without an offset is UTC, as the page reads it; one with an offset keeps it. */
function stepTime(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const clock = text(value, 40);
  const match = UTC_CLOCK.exec(clock);
  if (match) {
    const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0), Number((match[7] ?? '').slice(0, 3).padEnd(3, '0'))));
    if (date.getUTCMonth() === month - 1 && date.getUTCDate() === day && date.getUTCHours() === hour) return date.toISOString();
  } else if (OFFSET_CLOCK.test(clock)) {
    const instant = Date.parse(clock);
    if (Number.isFinite(instant)) return new Date(instant).toISOString();
  }
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
}

interface Course {
  pickedUp: boolean;
  failed: boolean;
  returning: boolean;
  courier: boolean;
}

interface Reading { stage?: Stage; return_state?: 'under_way' }

/** A return's stage: under way to the sender after a failed delivery, a leg of the round trip otherwise. */
const returnReading = (course: Course): Reading => (course.failed ? { stage: 'exception', return_state: 'under_way' } : { stage: 'in_transit' });

/**
 * A status code's stage and the page's title for it, read with the steps before it as the page reads
 * them. After a pickup, an Xpedist courier rides to the recipient: out for delivery. A return that follows
 * a failed delivery is a return to the sender; one that follows a handover is the Retur Instant service
 * bringing something back, and its end completes the order.
 */
function reading(status: string, course: Course): Reading & { title: string } {
  switch (status) {
    case 'pending': return { stage: 'registered', title: course.courier ? 'Comandă în așteptare' : 'Comandă plasată' };
    case 'confirmed': return { stage: 'registered', title: 'Comandă confirmată' };
    case 'in_transit':
      if (course.returning) return { ...returnReading(course), title: 'În drum spre destinatar' };
      return course.pickedUp ? { stage: 'out_for_delivery', title: 'În drum spre destinatar' } : { stage: 'registered', title: 'Curierul este pe drum' };
    case 'picked_up': return { stage: 'accepted', title: 'Colet preluat' };
    case 'absent': return { stage: 'failed_attempt', title: 'Livrare nereușită' };
    case 'retur': return { ...returnReading(course), title: 'Retur către expeditor' };
    case 'delivered':
      return course.returning ? { stage: course.failed ? 'returned' : 'delivered', title: 'Retur finalizat' } : { stage: 'delivered', title: 'Colet livrat' };
    case 'cancelled': return { stage: 'exception', title: 'Comandă anulată' };
    default: return { title: status };
  }
}

/** What the steps say about the order's course once a step is read. */
function after(course: Course, status: string): Course {
  return {
    pickedUp: course.pickedUp || status === 'picked_up',
    failed: course.failed || status === 'absent',
    returning: course.returning || status === 'retur',
    courier: course.courier || COURIER_WORK.has(status),
  };
}

/** The number the tracker answered for, when it is the one asked or, for a legacy code, the order's current AWB. */
function answersFor(awbNumber: string, number: string): boolean {
  const answered = awbNumber.replace(/\s+/gu, '');
  if (CURRENT.test(number)) return answered.toUpperCase() === number;
  return answered === number || CURRENT.test(answered.toUpperCase());
}

/**
 * The tracker's reply for one AWB: its steps newest first, each staged by its status code and the steps
 * before it, and the order's stage by its status code. HTTP 404 with a message is not found.
 */
export function parseXpedistReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeXpedistNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (httpStatus === 404) {
    if (isRecord(reply) && typeof reply.message === 'string' && reply.message.trim()) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid not-found reply`);
  }
  if (!isRecord(reply) || typeof reply.awbNumber !== 'string' || typeof reply.status !== 'string' || !Array.isArray(reply.timeline)
    || !isRecord(reply.packageDetails) || !isRecord(reply.sender) || !isRecord(reply.recipient)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  }
  if (!answersFor(reply.awbNumber, number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another AWB`);
  if (reply.timeline.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many steps`);

  let course: Course = { pickedUp: false, failed: false, returning: false, courier: false };
  const events: CarrierEvent[] = [];
  for (const step of reply.timeline) {
    if (!isRecord(step) || typeof step.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const status = text(step.status, 40);
    if (!status) throw new SchemaError(PROVIDER, `${PROVIDER} returned a step without a status`);
    const time = stepTime(step.timestamp);
    const { stage, return_state, title } = reading(status, course);
    course = after(course, status);
    // A step's place is a pickup or delivery address: the recipient's is read from the recipient.
    events.push({ ...(time ? { time } : {}), description: title, provider_code: status,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}), ...(return_state ? { return_state } : {}) });
  }
  // Newest first, as the page shows them: the reply lists the steps oldest first.
  events.reverse();
  const status = text(reply.status, 40);
  const parcel = reading(status, course);
  // The tracker holds the order but shows no step yet.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const latest = events[0]!;
  const service = typeof reply.packageDetails.service === 'string' ? SERVICES[reply.packageDetails.service] : undefined;
  // A firm's name alone: the one beside it is its contact's.
  const sender = (reply.sender.type === 'company' && shown(reply.sender, 'companyName')) || shown(reply.sender, 'name');
  const receiver = partyName(reply.recipient);
  // "Strada Model 2, Cluj-Napoca": the street, then the town on the last line.
  const address = shown(reply.recipient, 'address', 300).replace(/,\s*([^,]+)$/, '\n$1');
  return {
    status: parcel.stage ? languageStageStatus(parcel.stage) : 'unknown',
    ...(parcel.stage ? { current_stage: parcel.stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: status,
    last_status_text: parcel.stage ? parcel.title : latest.description!,
    last_update: events.find((event) => event.time)?.time ?? null,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
