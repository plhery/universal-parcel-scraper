/**
 * Aeroméxico Cargo's tracker, amcargo.aeromexico.com/track. The page's script asks a JSON service for one waybill and
 * gets the airline's Cargo-IMP status answer (FSA) as text: before each milestone a line with the waybill, its airports
 * and all its pieces, then the milestone's code, flight, day and month, station and pieces, oldest first.
 */
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withTieOrder } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { aeromexicoStage, statusMap, wordingOf } from './status.js';

export const PROVIDER = 'Aeroméxico Cargo';
export const AEROMEXICO_MAX_BYTES = 512 * 1024;
const MAX_LINES = 1000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// A leap day can be four years back.
const YEARS_BACK = 4;
const DAY_CHANGES = new Map([['', 0], ['N', 1], ['P', -1]]);
// "139-00000000JFKMEX/T3K459.00": the waybill, its two airports, all its pieces and their weight.
const WAYBILL = /^(\d{3}-\d{8})([A-Z]{3})([A-Z]{3})\/T(\d{1,5})([KL])(\d+(?:\.\d+)?)/;
// "RCF/AM0409/09MAR2341/MEX/T3K459.00", "DEP/AM0409/09MAR/JFKMEX/T3K459.00/A1450/A1948", "DLV/10MAR0715/MEX/T3K459.00/NAME".
// "RCF/AM0409/09MAR0159-N/MEX/T3K459.00" keeps its flight's day: "-N" puts the clock on the day after it, "-P" before it.
const MILESTONE = /^([A-Z]{3})(?:\/([A-Z\d]{2}(?:\d{1,4}[A-Z]?)?))?\/(\d{2}[A-Z]{3})(?:(\d{4})(?:-([A-Z]))?)?\/([A-Z]{3})(?:[A-Z]{3})?(?:\/[A-Z]{4})?\/[A-Z](\d{1,5})[KL][^/]*(?:\/(.*))?$/;

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** The prefix 139 and an eight-digit serial with its check digit, hyphenated as the tracker's answer has them. */
export function normalizeAeromexicoWaybill(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  const serial = /^139(\d{8})$/.exec(compact)?.[1] ?? '';
  if (!hasMod7CheckDigit(serial)) throw new InvalidInputError(PROVIDER, 'Enter an Aeroméxico Cargo air waybill: 139, then eight digits');
  return `139-${serial}`;
}

/**
 * A station's wall clock, or its day alone. The answer gives a day and a month: the year is the latest that puts them
 * no later than a day after the lookup, a day being room for the stations' zones. A clock some other number of days from
 * its flight's leaves that day alone.
 */
function wallClock(date: string, time: string, change: string, now: number): string {
  const [day, month] = [Number(date.slice(0, 2)), MONTHS.indexOf(date.slice(2)) + 1];
  if (time && !/^(?:[01]\d|2[0-3])[0-5]\d$/.test(time)) return invalid(`${PROVIDER} returned an invalid scan time`);
  const latest = DateTime.fromMillis(now, { zone: 'UTC' }).plus({ days: 1 });
  const days = DAY_CHANGES.get(change);
  for (let year = latest.year; month && year >= latest.year - YEARS_BACK; year -= 1) {
    const local = calendarDay(year, month, day);
    if (!local || local > latest.toFormat('yyyy-MM-dd')) continue;
    if (!time || days === undefined) return local;
    return `${DateTime.fromISO(local, { zone: 'UTC' }).plus({ days }).toFormat('yyyy-MM-dd')}T${time.slice(0, 2)}:${time.slice(2)}:00`;
  }
  return invalid(`${PROVIDER} returned an invalid scan date`);
}

/** The status answer's lines, or the error the service's reply stands for. */
function readLines(body: string, status: number): string[] {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    return invalid(`${PROVIDER} returned an invalid reply`);
  }
  const message = isRecord(reply) && typeof reply.message === 'string' ? reply.message : '';
  if (message === 'Track not found') throw new NotFoundError(PROVIDER);
  if (message === 'Track not information') throw new NoHistoryError(PROVIDER);
  if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
  const answer = isRecord(reply) && typeof reply.data === 'string' ? reply.data : invalid(`${PROVIDER} returned an invalid reply`);
  const lines = answer.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!/^FSA\/\d+$/.test(lines[0] ?? '') || lines.length > MAX_LINES) return invalid(`${PROVIDER} returned an invalid status answer`);
  return lines.slice(1);
}

/** The waybill's milestones, newest first, or the error the tracker's answer stands for. */
export function parseAeromexicoReply(body: string, raw: string, { status: http = 200, now = Date.now() } = {}): CarrierResult {
  const number = normalizeAeromexicoWaybill(raw);
  const lines = readLines(body, http);
  const waybills = lines.flatMap((line) => { const read = WAYBILL.exec(line); return read ? [read] : []; });
  const [waybill] = waybills;
  if (!waybill) return invalid(`${PROVIDER} omitted the air waybill`);
  if (waybills.some((read) => read[1] !== number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another air waybill`);
  const [, , origin, destination, total] = waybill;

  const events: CarrierEvent[] = [];
  const arrived = { pieces: 0 }, collected = { pieces: 0 };
  let moved = false;
  let delivery: CarrierEvent | undefined;
  let signedBy = '';
  /** Whether a scan at the destination brings the pieces scanned so there to all of them. */
  const completes = (count: { pieces: number }, station: string, pieces: string): boolean => {
    if (station !== destination) return false;
    count.pieces += Number(pieces);
    return count.pieces >= Number(total);
  };
  for (const line of lines) {
    const code = /^([A-Z]{3})\//.exec(line)?.[1];
    if (!code) continue;
    const read = MILESTONE.exec(line);
    if (!read) {
      // Lines of remarks and customs data share the form of a milestone's code; a milestone the page shows must be read.
      if (wordingOf(code, false)) return invalid(`${PROVIDER} returned an unreadable milestone`);
      continue;
    }
    const [, , flight = '', date = '', clock = '', change = '', station = '', pieces = '0', rest = ''] = read;
    const available = code === 'RCF' && completes(arrived, station, pieces);
    const wording = wordingOf(code, available);
    // A departure's own time follows its pieces: "A" for actual, "E" or "S" for one still planned.
    const time = clock || (code === 'DEP' ? /^A(\d{4})(?:\/|$)/.exec(rest)?.[1] ?? '' : '');
    const staged = aeromexicoStage(code, available);
    const event: CarrierEvent = { description: wording ?? code, provider_code: code, location: station,
      ...(staged ? { stage: staged, stage_source: 'carrier_map' } : {}) };
    if (code === 'BKD') {
      // Its day is the booked flight's, which can be weeks ahead, and its airport the one the flight leaves from.
      event.description = `${event.description} (${[flight, date].filter(Boolean).join(', ')})`;
      if (station !== origin || moved) delete event.location;
      if (moved) {
        // A booking made once the goods are handed over does not take them back.
        delete event.stage;
        delete event.stage_source;
      }
    } else {
      event.local_time = wallClock(date, time, change, now);
      if (flight) event.description = `${event.description} (${flight})`;
      moved ||= staged !== undefined;
    }
    if (staged === 'ready_for_pickup' && station !== destination) event.stage = 'in_transit';
    if (staged === 'delivered') {
      if (completes(collected, station, pieces)) delivery = event;
      // The pieces of a split shipment can be collected apart: the last collection delivers it.
      else event.stage = 'in_transit';
      const name = clean(rest, 80);
      if (/\p{L}{2}/u.test(name)) signedBy = name;
    }
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  events.reverse();
  withTieOrder(events);

  // The papers can be handed over after the goods, which does not take the delivery back.
  const leading = delivery ?? leadingScan(events, statusMap);
  const stage = leading?.stage as Stage | undefined;
  const shown = delivery ?? events[0]!;
  const dated = delivery ?? events.find((event) => event.local_time);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: shown.description!,
    provider_code: shown.provider_code!,
    last_update: null,
    ...(dated ? { last_update_local: dated.local_time } : {}),
    expected_delivery: null,
    ...(delivery && signedBy ? { signed_by: signedBy } : {}),
    ...(waybill[5] === 'K' && Number(waybill[6]) > 0 ? { weight_kg: Number(waybill[6]) } : {}),
    events,
  };
}
