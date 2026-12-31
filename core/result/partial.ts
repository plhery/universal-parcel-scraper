/**
 * Whether a fallback's history should replace a carrier's partial answer, and what of the carrier's
 * own answer it keeps, and which of a fallback's rows are the carrier's forecasts. The tracker
 * applies this to every partial direct answer and every direct answer without history; hosts that
 * route lookups themselves apply the same rules.
 */
import { deliveryHandoff } from '../catalog/handoff.js';
import { carrierIdFromName } from '../catalog/hints.js';
import { carrierBrand } from '../catalog/networks.js';
import { isValidS10TrackingNumber } from '../detection/index.js';
import { EXPLICIT_OFFSET_PATTERN, explicitOffsetTime } from '../time/index.js';
import { eventTimestamp } from '../time/result.js';
import type { Stage } from '../../generated/catalog.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { withoutEvents } from './due.js';
import { endEstimate, isFinalStage } from './final.js';
import { announcedReturn, onReturnLeg } from '../status/returnLeg.js';
import { withReturnStates } from '../status/returnState.js';
import { deliveredToDoor } from './pickup.js';
import { resolveResult, type ResolvedEvent, type ResolvedResult } from './resolve.js';

/**
 * How far along a parcel is, for comparing two answers about it. Stages a parcel
 * moves between in either order share a rank; `exception` has none.
 */
export const PROGRESS: Partial<Record<Stage, number>> = {
  pending: 0, registered: 1, accepted: 2, in_transit: 3, customs: 3,
  out_for_delivery: 4, failed_attempt: 4, ready_for_pickup: 4, delivered: 5, returned: 5,
};

/** A provider relaying the carrier's newest scan can drop its seconds. */
const SAME_SCAN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The span of instants a clock can name: one with an offset, else its wall time in any zone, UTC−12 to UTC+14. */
interface ClockSpan { earliest: number; latest: number }

function clockSpan(value: unknown): ClockSpan | null {
  if (typeof value !== 'string') return null;
  const exact = explicitOffsetTime(value);
  if (exact) return { earliest: exact.timestamp, latest: exact.timestamp };
  // A wall clock needs a whole calendar date: a time alone would read as today, a month as its first day.
  if (EXPLICIT_OFFSET_PATTERN.test(value.trim()) || !/^\s*(?:\d{4}-\d{2}-\d{2}|\d{2}[./]\d{2}[./]\d{4})/.test(value)) return null;
  const wall = Date.parse(eventTimestamp(value, 'UTC') ?? '');
  if (!Number.isFinite(wall)) return null;
  // A date alone can be any time of that day.
  return { earliest: wall - 14 * HOUR_MS, latest: wall + (/\d:\d\d/.test(value) ? 12 : 36) * HOUR_MS };
}

/** Where a result's newest clock can fall, from every clock it states, or null without one. */
function newestSpan(result: ResolvedResult): ClockSpan | null {
  const spans = [result.last_update, result.last_update_local, ...result.events.flatMap(event => [event.time, event.local_time])]
    .map(clockSpan).filter((span): span is ClockSpan => span !== null);
  return spans.length ? { earliest: Math.max(...spans.map(span => span.earliest)), latest: Math.max(...spans.map(span => span.latest)) } : null;
}

/** Where an event's own clock can fall, or null without one. */
const eventSpan = (event: ResolvedEvent): ClockSpan | null => clockSpan(event.time) ?? clockSpan(event.local_time);

/**
 * How many scans a history holds. A provider can relay one scan twice in two wordings, so events
 * at the same minute and stage count once; an event without a time of day counts on its own.
 */
function scanCount(result: ResolvedResult): number {
  return new Set(result.events.map((event, index) => {
    const clock = [event.time, event.local_time]
      .find((value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value));
    return clock ? `${clock.slice(0, 16).replace(' ', 'T')}|${event.stage}` : index;
  })).size;
}

/**
 * Whether a history holds the carrier's final stage no earlier than the carrier, with only scans
 * of an earlier rank after it: its newest event at that stage is not behind the carrier's own, or
 * behind the carrier's state for a summary.
 */
function reached(answer: ResolvedResult, direct: ResolvedResult, stage: string): boolean {
  const index = answer.events.findIndex(event => event.stage === stage);
  if (index < 0) return false;
  // A scan uploaded late, such as processing, may follow it; a delivery, a return or an exception may not.
  const rank = PROGRESS[stage as Stage] ?? 0;
  if (answer.events.slice(0, index).some(event => (PROGRESS[event.stage] ?? rank) >= rank)) return false;
  const theirs = answer.events[index]!;
  const own = direct.events.find(event => event.stage === stage);
  const ours = own ? eventSpan(own) : newestSpan(direct);
  const their = eventSpan(theirs);
  return !(ours && their && their.latest + SAME_SCAN_MS < ours.earliest);
}

/**
 * Whether a provider names one of `carriers`. A brand's networks can share a number's shape and
 * providers name the brand ("gofo" for a GOFO France parcel), so another network of the same
 * brand counts as that carrier.
 */
export function namesOneOf(named: string, carriers: readonly string[]): boolean {
  const brand = carrierBrand(named);
  return carriers.some((id) => id === named || (brand !== undefined && carrierBrand(id) === brand));
}

/**
 * The carriers a fallback's answer about a parcel filed under `carrier` may name, by `evidence`,
 * an answer about the parcel: the carrier, the one it hands the parcel to or the partner it names
 * (`deliveryHandoff`), each with the other networks of its brand (`namesOneOf`). Null for a
 * checksum-valid S10 number, one postal item for every operator that carries it.
 */
export function parcelOwners(carrier: string, number: string, evidence: CarrierResult): string[] | null {
  return isValidS10TrackingNumber(number) ? null
    : [carrier, evidence.delivery_carrier, deliveryHandoff(carrier, number, evidence)?.carrier].filter((id): id is string => typeof id === 'string');
}

/** Whether an answer's current state is the way back to the sender. */
const goesBack = (result: ResolvedResult): boolean =>
  result.current_stage === 'exception' && (result.events[0]?.return_state ?? result.return_state) === 'under_way';

/**
 * Whether a provider's answer should replace a partial direct one. It must hold more scans, name
 * no other carrier than `carriers` (any carrier when null), and not be behind the carrier's own
 * state (`notBehind`).
 */
function fuller(answer: ResolvedResult, direct: ResolvedResult, carriers: readonly string[] | null): boolean {
  if (scanCount(answer) <= scanCount(direct)) return false;
  if (carriers && typeof answer.discovered_carrier === 'string' && !namesOneOf(answer.discovered_carrier, carriers)) return false;
  return notBehind(answer, direct);
}

/**
 * Whether an answer is not behind the carrier's own state. Clocks rule a provider out when even its
 * latest reading is before the carrier's earliest one. A final direct stage needs the same stage,
 * or a history that reached it too with only scans of an earlier rank after it, such as a scan
 * uploaded after the delivery; otherwise an earlier stage never replaces it. A different stage of
 * the same rank, or an exception against another stage, needs a newest scan that is certainly
 * later. Two exceptions can be two problems, so the provider's must be certainly no earlier, as
 * when it relays the carrier's own. A return under way goes on: the provider's can be on it too,
 * or say that the sender has the parcel.
 */
function notBehind(answer: ResolvedResult, direct: ResolvedResult): boolean {
  const ours = newestSpan(direct);
  const theirs = newestSpan(answer);
  if (ours && theirs && theirs.latest + SAME_SCAN_MS < ours.earliest) return false;
  const was = direct.current_stage;
  const now = answer.current_stage;
  if (was === undefined || (now === was && now !== 'exception')) return true;
  if (goesBack(direct) && (now === 'returned' || goesBack(answer))) return true;
  const from = PROGRESS[was as Stage];
  const to = PROGRESS[now as Stage];
  if (isFinalStage(was)) return from !== undefined && to !== undefined && to < from && reached(answer, direct, was);
  if (from !== undefined && to !== undefined && from !== to) return to > from;
  if (now === was) return Boolean(ours && theirs && theirs.earliest + SAME_SCAN_MS >= ours.latest);
  return Boolean(ours && theirs && theirs.earliest > ours.latest + SAME_SCAN_MS);
}

/** What the carrier states about the parcel beside its scans; each group is kept whole. */
const CARRIER_FACTS = [
  ['expected_delivery', 'expected_delivery_from', 'expected_delivery_withdrawn'], ['delivery_carrier', 'delivery_carrier_source', 'delivery_tracking_number'],
  ['destination_country', 'destination_country_name'], ['canonical_tracking_number'], ['international_tracking_number'],
  ['shipment_number', 'piece_numbers'],
  ['sender_name'], ['receiver_name'], ['receiver_address'], ['signed_by'], ['courier_name', 'courier_phone'], ['delivery_note'], ['pickup_point', 'pickup_hours'], ['pickup_deadline'], ['pickup_code'], ['delivered_at'], ['weight_kg'], ['dimensions_text'], ['service_name'], ['shipping_partner'], ['signature_required'], ['import_charges'],
  ['waiting_reason'],
  ['planned_events'],
] as const;

/** The carrier's current status, which a final stage keeps over a history that scanned on after reaching it. */
const CARRIER_STATE = ['status', 'current_stage', 'current_stage_source', 'last_status_text', 'provider_code'] as const;

/**
 * `raw`, the provider's answer as it came, with the carrier's own facts it lacks. An estimate does
 * not outlive a final stage or the start of the way back, a pickup point a door delivery the history shows, a last day to
 * collect the parcel and the point's hours its wait there, nor the code that releases it a final stage,
 * nor the reason for a wait another stage. Both answers are compared resolved.
 */
function withCarrierFacts<T extends CarrierResult>(raw: T, answer: ResolvedResult, direct: ResolvedResult): T {
  const merged: CarrierResult = { ...raw };
  let stage = answer.current_stage;
  if (isFinalStage(direct.current_stage) && answer.current_stage !== direct.current_stage) {
    for (const field of CARRIER_STATE) {
      if (direct[field] === undefined) delete merged[field];
      else Object.assign(merged, { [field]: direct[field] });
    }
    stage = direct.current_stage;
  }
  // Nor does the provider's own estimate.
  if (isFinalStage(stage)) endEstimate(merged);
  if (direct.expected_delivery_withdrawn && answer.expected_delivery) {
    const withdrawal = newestSpan(direct);
    const provider = newestSpan(answer);
    if (!provider || !withdrawal || provider.earliest <= withdrawal.latest) {
      merged.expected_delivery = null;
      delete merged.expected_delivery_from;
      merged.expected_delivery_withdrawn = true;
    }
  }
  for (const group of CARRIER_FACTS) {
    if (group[0] === 'expected_delivery' && (isFinalStage(stage) || goesBack(answer))) continue;
    if (group[0] === 'pickup_deadline' && stage !== 'ready_for_pickup') continue;
    if (group[0] === 'pickup_code' && isFinalStage(stage)) continue;
    if (group[0] === 'waiting_reason' && stage !== direct.current_stage) continue;
    if (group[0] === 'pickup_point' && deliveredToDoor({ ...answer, current_stage: stage })) continue;
    if (group.every(field => answer[field] == null) && group.some(field => direct[field] != null)) {
      for (const field of group) if (direct[field] != null) Object.assign(merged, { [field]: direct[field] });
    }
  }
  if (stage !== 'ready_for_pickup') delete merged.pickup_hours;
  return merged as T;
}

/** Whether `place`, the carrier's, tells more than a copy's: the copy names none, or only its last part ("GB" for "AB1 2CD, GB"). */
function tellsMore(place: string, copied: unknown): boolean {
  const bare = typeof copied === 'string' ? copied.trim().toLowerCase() : '';
  return bare === '' || place.toLowerCase().endsWith(`, ${bare}`);
}

/**
 * `raw` with the places the carrier gives its own scans on the copies of them that name none or less: a copy at the
 * scan's clock (`atClock`) in its stage, one to one. A provider can drop where the carrier says it delivered.
 */
function withCarrierPlaces<T extends CarrierResult>(raw: T, answer: ResolvedResult, direct: ResolvedResult): T {
  const holds = (scan: ResolvedEvent, copy: ResolvedEvent) => copy.stage === scan.stage
    && [scan.time, scan.local_time].some(clock => typeof clock === 'string' && atClock(copy, clock));
  const places = new Map<number, string>();
  for (const scan of direct.events) {
    const place = scan.location?.trim();
    if (!place) continue;
    const copies = answer.events.flatMap((copy, index) => holds(scan, copy) ? [index] : []);
    const [index] = copies;
    if (copies.length !== 1 || index === undefined || direct.events.some(other => other !== scan && holds(other, answer.events[index]!))) continue;
    if (tellsMore(place, answer.events[index]!.location)) places.set(index, place);
  }
  return places.size ? { ...raw, events: raw.events!.map((event, index) => places.has(index) ? { ...event, location: places.get(index)! } : event) } : raw;
}

/** The postal union's register (GTT): each post's own scans of the item, not a competitor's reading of them. */
const REGISTER = 'UPU';
/** A post gives a number to another item after a year; an item's own scans don't lie this far apart. */
const EARLIER_ITEM_MS = 180 * DAY_MS;

/**
 * Whether `row` is the newer of two scans. Clocks that can't tell, such as a wall clock of an unknown zone beside an
 * instant, leave it to the rung of `PROGRESS`, then to the wall clocks.
 */
function newerScan(row: ResolvedEvent, scan: ResolvedEvent): boolean {
  const [left, right] = [explicitOffsetTime(row.time), explicitOffsetTime(scan.time)];
  if (left && right) return left.timestamp > right.timestamp;
  const [theirs, ours] = [eventSpan(row), eventSpan(scan)];
  if (theirs && ours && (theirs.earliest > ours.latest || theirs.latest < ours.earliest)) return theirs.earliest > ours.latest;
  const [to, from] = [PROGRESS[row.stage], PROGRESS[scan.stage]];
  if (to !== undefined && from !== undefined && to !== from) return to > from;
  const wall = (event: ResolvedEvent) => String(event.local_time ?? event.time ?? '').slice(0, 19).replace(' ', 'T');
  return wall(row) > wall(scan);
}

/**
 * Whether a register's row is the carrier's `scan`, in the order the pairs are looked for: at its instant, then at its wall
 * clock (`atClock`), in its stage before its rung, as an arrival and its presentation to customs can share a minute; in its
 * stage at the same minute of an hour, for a row no zone dates, unless the scan is older than `older`, the register's next
 * row with an instant; the same end within a day, as an item is delivered or returned once; or in its stage on the day that
 * is all the carrier says of it.
 */
const COPIES: readonly ((row: ResolvedEvent, scan: ResolvedEvent, older: number) => boolean)[] = [
  (row, scan) => row.stage === scan.stage && atInstant(row, scan),
  (row, scan) => row.stage === scan.stage && atScan(row, scan),
  (row, scan) => sameRung(row, scan) && atInstant(row, scan),
  (row, scan) => sameRung(row, scan) && atScan(row, scan),
  (row, scan, older) => {
    const [theirs, ours] = [eventSpan(row), eventSpan(scan)];
    return row.stage === scan.stage && row.instant === null && scan.instant !== null && theirs !== null && ours !== null
      && theirs.earliest <= ours.latest && ours.earliest <= theirs.latest && Date.parse(scan.instant) >= older
      && Math.floor(theirs.earliest / SAME_SCAN_MS) % 60 === Math.floor(ours.earliest / SAME_SCAN_MS) % 60;
  },
  (row, scan) => {
    const [theirs, ours] = [eventSpan(row), eventSpan(scan)];
    return row.stage === scan.stage && isFinalStage(row.stage) && theirs !== null && ours !== null
      && theirs.earliest - ours.latest < DAY_MS && ours.earliest - theirs.latest < DAY_MS;
  },
  (row, scan) => row.stage === scan.stage && [scan.time, scan.local_time].some(clock => typeof clock === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(clock) && String(row.local_time ?? row.time).startsWith(clock)),
];

const atInstant = (row: ResolvedEvent, scan: ResolvedEvent): boolean => row.instant !== null && scan.instant !== null
  && Math.abs(Date.parse(row.instant) - Date.parse(scan.instant)) < SAME_SCAN_MS;

const sameRung = (row: ResolvedEvent, scan: ResolvedEvent): boolean =>
  row.stage === scan.stage || (PROGRESS[row.stage] !== undefined && PROGRESS[row.stage] === PROGRESS[scan.stage]);

const atScan = (row: ResolvedEvent, scan: ResolvedEvent): boolean =>
  [scan.time, scan.local_time].some(clock => typeof clock === 'string' && atClock(row, clock));

/**
 * Whether `answer` is certainly newer than `direct` by the instants of both, in a stage of the same rung or one without a
 * rung. `notBehind` reads the wall clock a carrier gives beside its instant too, which widens the instant by hours.
 */
function laterStage(answer: ResolvedResult, direct: ResolvedResult): boolean {
  const [to, from] = [PROGRESS[answer.current_stage as Stage], PROGRESS[direct.current_stage as Stage]];
  const newest = explicitOffsetTime(answer.events[0]?.time);
  return newest !== null && (to === undefined || from === undefined || to === from) && [direct.last_update, direct.events[0]?.time]
    .every(clock => (explicitOffsetTime(clock)?.timestamp ?? Infinity) + SAME_SCAN_MS < newest.timestamp);
}

/** The country of a register's office, by its code ("GBLALA") or its town's name ("London, GB"), or null for another place. */
function officeCountry({ location }: ResolvedEvent): string | null {
  const match = /^([A-Z]{2})[A-Z]{3}[A-Z0-9]$|, ([A-Z]{2})$/.exec(location ?? '');
  return match?.[1] ?? match?.[2] ?? null;
}

/** A carrier's answer that holds only its current status or only part of its history. */
export function isPartialAnswer(result: CarrierResult): boolean {
  return result.summary_only === true || result.history_truncated === true;
}

/**
 * A fallback's answer in place of the carrier's partial one, `direct`, with the carrier's own facts
 * and places of its scans the fallback lacks, or null when the carrier's answer stands. The fallback must hold more scans,
 * name no carrier other than `carrier`, the one the carrier hands the parcel to or the partner it
 * names, or another network of their brand, and not be behind the carrier's state. A checksum-valid S10 number is one postal item for
 * every operator that carries it, so a fallback for it may name any of them. Its copies of the
 * rows the carrier holds back as written ahead (`written_ahead`) are no scans and are set aside,
 * and so are the rows it says another carrier reported (`withoutOtherCarriers`).
 */
export function fillPartialAnswer<T extends CarrierResult>(carrier: string, number: string, direct: CarrierResult, answer: T): T | null {
  const ours = resolveResult(direct);
  const owners = parcelOwners(carrier, number, ours);
  const relayed = fallbackRows(answer, direct, owners);
  if (!relayed) return null;
  const theirs = resolveResult(relayed);
  return fuller(theirs, ours, owners) ? withCarrierFacts(withCarrierPlaces(relayed, theirs, ours), theirs, ours) : null;
}

/** A fallback's answer without the rows that are no scans of the carrier's: those it holds back and another carrier's. */
function fallbackRows<T extends CarrierResult>(answer: T, direct: CarrierResult, owners: readonly string[] | null): T | null {
  const ahead = withoutWrittenAhead(answer, direct.written_ahead ?? []);
  return ahead && withoutOtherCarriers(ahead, owners);
}

/**
 * A post's truncated history, `direct` (its own answer, none joined before), with the rows UPU's register of the posts'
 * own scans holds beside it, each marked `relayed_by`, or null when it adds none. Unlike a provider's history the
 * register's does not replace the carrier's: it lists the item's milestones, not the post's stops between them. A row
 * that is one of the carrier's scans (`COPIES`), one to one, is left out. Rows half a year older than every scan of the
 * carrier's are an earlier item's under the number. The carrier's state stays too, unless the register's newest row is
 * the newest of both and not behind it (`notBehind`), or is the item's end with only transit scans of the carrier's
 * within a day after it, uploaded late. The register gives a returned item the words of any other's: after a scan that
 * has the carrier take it back its rows are read as that way (`announcedReturn`), and only the end of it moves the
 * carrier's state.
 */
export function joinPostalRegister(carrier: string, number: string, direct: CarrierResult, answer: CarrierResult): CarrierResult | null {
  const ours = resolveResult(direct);
  const register = fallbackRows(answer, direct, parcelOwners(carrier, number, ours));
  if (!register) return null;
  const theirs = resolveResult(register);
  /** The carrier's scans and, beside each, the place in the register of the row that is its copy. */
  const rows = direct.events!.map((event, index) => ({ event, scan: ours.events[index]!, index: -1 }));
  const clocks = ours.events.flatMap(event => eventSpan(event)?.earliest ?? []);
  const oldest = clocks.length ? Math.min(...clocks) : -Infinity;
  /** The rows that add nothing: an earlier item's, then the copies. */
  const aside = new Set(theirs.events.flatMap((row, index) => (eventSpan(row)?.latest ?? oldest) < oldest - EARLIER_ITEM_MS ? [index] : []));
  const older = theirs.events.map((_, index) => Date.parse(theirs.events.slice(index + 1).find(({ instant }) => instant !== null)?.instant ?? '') || -Infinity);
  // Oldest first: of a day's rows the one a carrier tells by its day alone is the arrival, not the departure after it.
  for (const copies of COPIES) {
    for (let index = theirs.events.length - 1; index >= 0; index -= 1) {
      const own = aside.has(index) ? undefined : rows.filter(row => row.index < 0 && copies(theirs.events[index]!, row.scan, older[index]!)).at(-1);
      if (!own) continue;
      own.index = index;
      aside.add(index);
    }
  }
  if (aside.size === theirs.events.length) return null;
  // The rows with an instant find their place first; each of the others then goes between its neighbours in the register.
  for (const dated of [true, false]) {
    theirs.events.forEach((row, index) => {
      if (aside.has(index) || (row.instant !== null) !== dated) return;
      const isNeighbour = (other: typeof rows[number]) => other.index >= 0 && (!dated || !ours.events.includes(other.scan));
      let at = 1 + rows.reduce((last, other, place) => isNeighbour(other) && other.index < index ? place : last, -1);
      const next = rows.findIndex(other => isNeighbour(other) && other.index > index);
      const end = next < 0 ? rows.length : next;
      // The register's own order counts where it holds the scan too, unless the instants of both tell.
      const newer = ({ scan, index: copied }: typeof rows[number]) => copied >= 0 && (row.instant === null || scan.instant === null
        || Date.parse(row.instant) === Date.parse(scan.instant)) ? index < copied : newerScan(row, scan);
      while (at < end && !newer(rows[at]!)) at += 1;
      rows.splice(at, 0, { event: { ...register.events![index]!, relayed_by: REGISTER }, scan: row, index });
    });
  }
  const joined: CarrierResult = { ...direct, history_truncated: true, events: rows.map(({ event }) => event) };
  delete joined.summary_only;
  const newest = theirs.events[0]!;
  const above = rows.findIndex(({ scan }) => scan === newest);
  const ended = above > 0 && isFinalStage(newest.stage) && rows.slice(0, above).every(({ scan }) =>
    PROGRESS[scan.stage] !== undefined && PROGRESS[scan.stage]! <= PROGRESS.in_transit! && (eventSpan(scan)?.earliest ?? Infinity) - (eventSpan(newest)?.latest ?? -Infinity) < DAY_MS);
  // The register's rows above the carrier's newest scan, and that one.
  const leg = rows.slice(0, rows.findIndex(({ scan }) => scan === ours.events[0]) + 1).map(({ scan }) => scan);
  const turned = leg.at(-1)!;
  const issuer = number.slice(-2);
  const isAbroad = (scan: ResolvedEvent) => ![null, issuer].includes(officeCountry(scan));
  const arrivesAbroad = (scan: ResolvedEvent) => scan.provider_code === 'EMD' && isAbroad(scan);
  const goesHome = (scan: ResolvedEvent) => scan.provider_code === 'EMD' ? officeCountry(scan) === issuer : scan.provider_code === 'EMC' && isAbroad(scan);
  // The borders the register has the item cross before that scan: once abroad, it can have left for home already.
  const crossed = theirs.events.filter(row => (arrivesAbroad(row) || goesHome(row)) && !leg.includes(row));
  const back = leg.length > 1 && turned.return_state === 'under_way' && announcedReturn(leg, {
    starts: scan => scan === turned || goesHome(scan),
    shows: scan => scan === turned ? crossed.length > 0 && goesHome(crossed[0]!) && crossed.some(arrivesAbroad) : goesHome(scan),
  });
  if (back) {
    leg.slice(0, Math.min(back.start + 1, leg.length - 1)).forEach(({ stage }, index) => Object.assign(joined.events![index]!, onReturnLeg(stage)));
    const end = leg[0]!;
    return end.stage !== 'delivered' && end.stage !== 'returned' ? withReturnStates({ ...joined, return_state: 'under_way' }) : { ...joined, status: 'exception',
      current_stage: 'returned', current_stage_source: 'carrier_map', last_status_text: end.description, last_update: end.time ?? null, last_update_local: end.local_time };
  }
  const leads = above === 0 && (notBehind(theirs, ours) || laterStage(theirs, ours)) && !(theirs.current_stage === ours.current_stage && newest.instant === null);
  if (isFinalStage(ours.current_stage) || !(leads || ended)) return joined;
  for (const field of [...CARRIER_FACTS.flat(), ...CARRIER_STATE, 'return_state', 'last_update', 'last_update_local'] as const) delete joined[field];
  for (const field of [...CARRIER_STATE, 'last_update', 'last_update_local'] as const) {
    if (register[field] !== undefined) Object.assign(joined, { [field]: register[field] });
  }
  return withCarrierFacts(joined, theirs, ours);
}

/**
 * A fallback's answer without the rows it says a carrier other than `carriers` reported
 * (`reporting_carrier`), another network of their brands aside (`namesOneOf`), or null when nothing
 * else remains: they are no scans of the carrier's. A provider can file another parcel's trip under
 * a number, a YunExpress parcel's beside the notice DHL Paket gave it. A row naming a carrier the
 * catalog does not know stays; any row stays when `carriers` is null.
 */
function withoutOtherCarriers<T extends CarrierResult>(answer: T, carriers: readonly string[] | null): T | null {
  if (!carriers) return answer;
  return withoutEvents(answer, (event) => {
    const named = typeof event.reporting_carrier === 'string' ? carrierIdFromName(event.reporting_carrier) : undefined;
    return named !== undefined && !namesOneOf(named, carriers);
  });
}

/** A clock's wall time, its minute and its seconds when it states them, or null without a date and a time of day. */
function wallTime(value: unknown): { minute: string; seconds?: string } | null {
  const match = typeof value === 'string' ? /^\s*(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/.exec(value) : null;
  return match ? { minute: `${match[1]}T${match[2]}`, ...(match[3] ? { seconds: match[3] } : {}) } : null;
}

/**
 * Whether an event is at `clock`: the same instant within a minute, or the same wall time, its
 * seconds too when both state them, as when a provider puts the carrier's wall clock in another
 * zone or labels it UTC. A carrier that keeps wall clocks names a row it holds back by its wall
 * clock alone, while 17TRACK gives the row's instant and keeps the clock it showed, the carrier's
 * wall clock under an offset it inferred, as `provider_time_iso`: that clock is compared too.
 */
function atClock(event: CarrierEvent, clock: string): boolean {
  const ahead = explicitOffsetTime(clock);
  const instant = explicitOffsetTime(event.time);
  if (ahead && instant && Math.abs(ahead.timestamp - instant.timestamp) < SAME_SCAN_MS) return true;
  const wall = wallTime(clock);
  return wall !== null && [event.time, event.local_time, event.provider_time_iso].map(wallTime).some(other => other?.minute === wall.minute
    && (!other.seconds || !wall.seconds || other.seconds === wall.seconds));
}

/**
 * A fallback's answer without its rows at `clocks`, those the carrier holds back as written ahead
 * of them (`writtenAheadClocks` of its error), or null when nothing else remains. When the newest
 * row goes, the status is read again from the rows left.
 */
export function withoutWrittenAhead<T extends CarrierResult>(answer: T, clocks: readonly string[]): T | null {
  return clocks.length ? withoutEvents(answer, event => clocks.some(clock => atClock(event, clock))) : answer;
}
