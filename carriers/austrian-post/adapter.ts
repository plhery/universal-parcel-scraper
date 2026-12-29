
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, countryTimeZone, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { austrianPostPlace } from './identity.js';
import { startsReturn } from './reasons.js';
import { austrianPostEventStatus, austrianPostShowsEstimate, austrianPostSummaryStatus } from './status.js';

const PROVIDER = 'Austrian Post';
// Published in the official tracking form's data-sendungsapiurlpublic attribute;
// the official client calls this read without the optional account token.
const ENDPOINT = 'https://api.post.at/sendungen/sv/graphqlPublic';
const ZONE = 'Europe/Vienna';
// The website's public directory of branches, partners and pickup stations, which its redirection form reads.
const BRANCHES = 'https://api.post.at/branchservice/core/graphql';
const BRANCH_KEY = /^\d{17}$/;
const BRANCH_TIMEOUT_MS = 3_000;
// Austrian Post's wording for an arrival in the destination country (IMP).
const ARRIVED = 'Sendung im Zielland angekommen';
// A scan place in Romania, where EURODIS hands Austrian Post's parcels to FAN Courier, as its tracker names
// the member to contact. FAN's own tracker answers the network's 24-digit barcode with the scans that follow.
const ROMANIA = /,\s*Rumänien$/i;
const EURODIS_BARCODE = /^\d{24}$/;
// The public read keeps a daily call quota for each address. Spent, it answers HTTP 403 with the time left until the
// quota renews: "Out of call volume quota. Quota will be replenished in 06:08:17.", days first when there are any.
const SPENT_QUOTA = /Out of call volume quota\.\s*Quota will be replenished in (?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})\b/;
// Where a scan after the round leaves the parcel while the summary still reads in delivery (IZ).
const AFTER_ROUND: ReadonlySet<string> = new Set(['failed_attempt', 'exception', 'ready_for_pickup', 'in_transit']);
// The summary's stages before the parcel moves: announced (AV) and accepted (AN).
const BEFORE_TRANSPORT: ReadonlySet<string> = new Set(['registered', 'accepted']);
// The read's placeholder for a scan it has no wording for.
const PLACEHOLDER = 'unknown';
// The labels post.at's own query gives such scans by their code and reason: a parcel station abroad taking the parcel
// in (ANI, reason PSP).
const PAGE_LABELS: Readonly<Record<string, string>> = {
  'ANI/PSP': 'Sendung an Paketstation im Ausland angenommen',
};

// An office named by its UPU code ("PLZ ROBUHB, Rumänien").
const POSTAL_OFFICE = /^[A-Z]{6}$/;
// The country alone, for a scan placed by its code ("PLZ IT").
const COUNTRY_AREA = /^PLZ\s+([A-Z]{2})$/;
// The scans of a parcel in the country it goes to: its arrival, its round and its delivery.
const AT_DESTINATION: ReadonlySet<string> = new Set(['IMP', 'AZT', 'IZ']);

/** The country a scan names, by its code or in the place of a delivery area. */
function scanCountry(raw: Record<string, unknown>): string | null {
  return countryCode(raw.eventcountry) ?? countryCode(COUNTRY_AREA.exec(clean(raw.eventPlaceName, 200))?.[1]);
}

/**
 * The zone of a partner's scan, or null for a scan whose offset stands. A partner abroad, a post or a member of the
 * EURODIS network, reports its scans to the minute on its own wall clock, and Austrian Post gives them Vienna's offset:
 * they came an hour late from Romania, Bulgaria and Lithuania and an hour early from Britain, against the partner's own
 * scans. A dispatch at an office named by its UPU code (`EXP`, "ROBUHB") kept its instant.
 */
function partnerZone(raw: Record<string, unknown>, timestamp: number, country: string | null): string | null {
  if (!country || country === 'AT' || timestamp % 60_000 !== 0) return null;
  if (clean(raw.status, 32) === 'EXP' && POSTAL_OFFICE.test(clean(raw.eventpostalcode, 32))) return null;
  return countryTimeZone(country);
}

/** The time until the address's quota renews, when the refusal says it is spent. */
function quotaWaitMs(error: UpstreamHttpError): number | undefined {
  const match = error.status === 403 ? SPENT_QUOTA.exec(error.diagnostics?.body_excerpt ?? '') : null;
  if (!match) return undefined;
  const [, days = '0', hours, minutes, seconds] = match;
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

type Estimate = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> & { end: number };

function viennaDay(timestamp: number): DateTime {
  return DateTime.fromMillis(timestamp, { zone: ZONE }).startOf('day');
}

/**
 * The delivery estimate, read as the tracking page reads it: `startDate` and
 * `endDate` are days on Vienna time, and `startTime` and `endTime`, which carry
 * offsets, make a window when they fall on those days. Otherwise the days stand.
 */
function estimateOf(range: unknown): Estimate | null {
  if (!isRecord(range)) return null;
  const first = isoTime(range.startDate, ZONE);
  const last = range.endDate == null ? first : isoTime(range.endDate, ZONE);
  if (!first || !last) return null;
  const from = viennaDay(first.timestamp);
  const to = viennaDay(last.timestamp);
  if (+to < +from) return null;
  const start = explicitOffsetTime(range.startTime);
  const end = explicitOffsetTime(range.endTime);
  if (start && end && start.timestamp <= end.timestamp
    && +viennaDay(start.timestamp) === +from && +viennaDay(end.timestamp) === +to) {
    return { expected_delivery: end.iso, ...(start.timestamp < end.timestamp ? { expected_delivery_from: start.iso } : {}), end: end.timestamp };
  }
  const fromDay = from.toISODate();
  const toDay = to.toISODate();
  if (!fromDay || !toDay) return null;
  return { expected_delivery: toDay, ...(fromDay !== toDay ? { expected_delivery_from: fromDay } : {}), end: to.endOf('day').toMillis() };
}

/**
 * Its 22-digit parcels, the 24-digit EURODIS barcodes of parcels it sends
 * abroad, the JJATA plates of parcels it sends to Germany, S10 items, its own
 * and those other posts send to Austria, the 14-digit numbers of the
 * Hermes Austria parcels it delivers, and one sender's references.
 */
/** The plate from DHL's range on a parcel Austrian Post sends to Germany. */
const JJATA_PLATE = /^JJATA\d{16}$/;
/** A sender's own reference, known to stand for one parcel. The reply names the parcel by Austrian Post's number alone. */
const SENDER_REFERENCE = /^ZOUS\d{11}$/;
/** Austrian Post's own number of a parcel: its 22 digits, or the S10 number of one it sends abroad. */
const ownNumber = (number: string): boolean => /^\d{22}$/.test(number) || (number.endsWith('AT') && isValidS10TrackingNumber(number));

export function normalizeAustrianPostNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^(?:\d{14}|\d{22}|\d{24}|JJATA\d{16})$/.test(number) && !SENDER_REFERENCE.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError(PROVIDER, 'Austrian Post requires a 14-, 22- or 24-digit number, a JJATA plate or a valid S10 postal identifier');
  }
  return number;
}

const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
/** The fields of a day's opening: from the first hour to the last, less the break at noon. */
const OPENING = 'openinghour closinghour middayclosures { openinghour closinghour }';

/** A day's openings. `middayclosures` holds the break: it begins at its `closinghour` and ends at its `openinghour`. */
function openings(day: Record<string, unknown>): DayHours | null {
  const [from, until] = [day.openinghour, day.closinghour];
  // The directory's own line calls midnight to midnight "0:00-24:00".
  if (from === '00:00:00' && until === '00:00:00' && day.middayclosures == null) return dayHours([['00:00', '24:00']]);
  if (day.middayclosures == null) return dayHours([[from, until]]);
  return isRecord(day.middayclosures) ? dayHours([[from, day.middayclosures.closinghour], [day.middayclosures.openinghour, until]]) : null;
}

const wholeDay = (day: DayHours | null): boolean => day?.join() === '00:00,24:00';

/**
 * When a branch is open: its week, whose missing days are closed as in the directory's own line ("Mo-Fr 8:00-18:00"),
 * and the days it names by date. One of those that can't be read leaves no hours, since the week is wrong on it. Neither
 * does midnight to midnight at a branch that closes every night: it may be the day it stays shut.
 */
function branchHours(branch: Record<string, unknown>, now: number): PickupHours | null {
  const [standard, exceptions] = [branch.standardstorehours, branch.storehourexceptions ?? []];
  if (branch.isactive !== true || !Array.isArray(standard) || !standard.length || !Array.isArray(exceptions)) return null;
  const rows = standard.filter(isRecord);
  if (rows.some(({ dayofweek }) => !WEEKDAYS.includes(String(dayofweek)))) return null;
  const week = WEEKDAYS.map((name) => {
    const [day, ...more] = rows.filter(({ dayofweek }) => dayofweek === name);
    return more.length ? null : day ? openings(day) : [];
  });
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const days: Record<string, DayHours> = {};
  for (const exception of exceptions) {
    const date = isRecord(exception) ? clean(exception.exceptiondate, 40).slice(0, 10) : '';
    if (date && date < yesterday) continue;
    const hours = isRecord(exception) && date && !days[date] ? openings(exception) : null;
    if (!hours || (wholeDay(hours) && !week.some(wholeDay))) return null;
    days[date] = hours;
  }
  return week.some((day) => day?.length) ? pickupHours({ time_zone: ZONE, read_at: new Date(now).toISOString(), week, days }) : null;
}

/** A branch of the directory: its name, then its street and its town, and when it is open. */
export function austrianPostBranch(payload: unknown, key: string, now = Date.now()): { point: string; hours: PickupHours | null } | null {
  const branch = isRecord(payload) && isRecord(payload.data) && isRecord(payload.data.branch) ? payload.data.branch : null;
  if (!branch || clean(branch.branchkey, 32) !== key) return null;
  const address = isRecord(branch.address) ? branch.address : {};
  const join = (...parts: unknown[]) => parts.map((part) => clean(part, 120)).filter(Boolean).join(' ');
  const point = [clean(branch.longname, 160), join(address.streetname, address.streetnumber), join(address.postalcode, address.city)].filter(Boolean).join('\n');
  return point ? { point, hours: branchHours(branch, now) } : null;
}

export function parseAustrianPostResponse(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeAustrianPostNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  if (Array.isArray(payload.errors) && payload.errors.length) throw new IndeterminateError(PROVIDER, 'Austrian Post could not complete its tracking query');
  if (!isRecord(payload.data) || !Object.hasOwn(payload.data, 'einzelsendung')) throw new SchemaError(PROVIDER);
  const parcel = payload.data.einzelsendung;
  // This is the official client's positive not-found signature.
  if (parcel === null) throw new NotFoundError(PROVIDER);
  if (!isRecord(parcel)) throw new SchemaError(PROVIDER, 'Austrian Post returned a different shipment');
  const own = clean(parcel.sendungsnummer, 64);
  // Once a partner abroad takes the parcel over, the reply names it by the partner's
  // number (sendungsnummer, activeIdentityCode: a EURODIS barcode, or an S10 number for
  // Germany) and keeps Austrian Post's own as originalIdentityCode.
  // A parcel for Germany can carry a second plate from DHL's range: asked for one, the reply can name the parcel by the
  // other, beside Austrian Post's own 22-digit number. Its scans are the ones a provider gives for the plate asked, to the
  // second, so the plate binds the reply and stays the parcel's number.
  const secondPlate = JJATA_PLATE.test(number) && JJATA_PLATE.test(own) && /^\d{22}$/.test(clean(parcel.originalIdentityCode, 64));
  const byReference = SENDER_REFERENCE.test(number) && ownNumber(own);
  if (!secondPlate && !byReference && ![own, parcel.activeIdentityCode, parcel.originalIdentityCode].some((code) => clean(code, 64) === number)) {
    throw new SchemaError(PROVIDER, 'Austrian Post returned a different shipment');
  }
  if (!Array.isArray(parcel.sendungsEvents) || parcel.sendungsEvents.length > 500) throw new SchemaError(PROVIDER, 'Austrian Post returned invalid tracking history');
  const parsed: Array<{ event: CarrierEvent; timestamp: number; index: number; mapped?: ClassifiedStatus; labelled?: true }> = [];
  const seen = new Set<string>();
  // The tracking page takes the newest scan's reason from the feed's order, oldest first.
  let newestReason = '';
  let inRomania = false;
  // An item another post sends to Austria, unlike a parcel for Germany under its S10 number there, has no number of Austrian Post's.
  const sender = isValidS10TrackingNumber(own) && !/^\d{22}$/.test(clean(parcel.originalIdentityCode, 64)) && !own.endsWith('AT') ? own.slice(-2) : null;
  let arrived = false;
  let destination: string | null = null;
  parcel.sendungsEvents.forEach((raw, index) => {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'Austrian Post returned an invalid scan');
    if (ROMANIA.test(clean(raw.eventPlaceName, 200))) inRomania = true;
    const reason = clean(raw.reasontypecode, 32);
    newestReason = reason;
    const stated = explicitOffsetTime(raw.timestamp);
    if (!stated) throw new SchemaError(PROVIDER, 'Austrian Post returned an incomplete scan');
    const given = clean(raw.trackingDesc, 500);
    const code = clean(raw.status, 32);
    // A scan with no place is where the parcel was: with the post that sends it, then in the country it arrived in.
    const country = scanCountry(raw) ?? (clean(raw.eventPlaceName, 200) ? null : sender && code === 'IMP' ? 'AT' : arrived ? destination : sender);
    if (AT_DESTINATION.has(code)) {
      if (code === 'IMP') arrived = true;
      if (sender) destination = 'AT';
      else if (country && country !== 'AT') destination = country;
    }
    const zone = partnerZone(raw, stated.timestamp, country);
    const read = zone ? isoTime(DateTime.fromMillis(stated.timestamp, { zone: ZONE }).toFormat("yyyy-MM-dd'T'HH:mm:ss"), zone) : null;
    const time = read && read.timestamp !== stated.timestamp ? read : stated;
    // The placeholder "unknown" is no wording: post.at's own query labels some of those scans by their code and reason.
    const wording = given.toLowerCase() === PLACEHOLDER ? PAGE_LABELS[`${code}/${reason}`] ?? '' : given;
    const providerCode = /^[A-Z0-9]{1,8}$/.test(code) ? code : '';
    // The tracking page lists a scan without wording under its date and time
    // alone, with no label from its codes. It keeps its code but no stage,
    // except the arrival in the destination country (IMP), which its code
    // names: it takes Austrian Post's wording for that arrival. One without a
    // code is skipped.
    const description = wording || (providerCode === 'IMP' ? ARRIVED : '');
    if (!description && !providerCode) return;
    const location = austrianPostPlace(clean(raw.eventPlaceName, 200));
    const mapped = wording ? austrianPostEventStatus(code, reason, wording)
      : code === 'IMP' ? austrianPostSummaryStatus('IV') : undefined;
    const key = JSON.stringify([time.iso, location, description, description ? '' : providerCode]);
    if (seen.has(key)) return;
    seen.add(key);
    parsed.push({ event: {
      time: time.iso, ...(description ? { description } : {}), ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped.stage } : {}), ...(providerCode ? { provider_code: providerCode } : {}),
      ...(mapped?.stage === 'exception' && startsReturn(code, reason, wording) ? { return_state: 'under_way' as const } : {}),
    }, timestamp: time.timestamp, index, ...(mapped ? { mapped } : {}), ...(wording && wording !== given ? { labelled: true as const } : {}) });
  });
  parsed.sort((a, b) => b.timestamp - a.timestamp || b.index - a.index);
  // A scan worded by the page's label says nothing the map stages: it keeps the stage of the scan before it, so its
  // wording is not read as a step of its own (the label's "angenommen" as an acceptance).
  for (let i = parsed.length - 1; i >= 0; i--) {
    const scan = parsed[i]!;
    const before = scan.labelled && !scan.event.stage ? parsed.slice(i + 1).find((older) => older.event.stage)?.event.stage : undefined;
    if (before) Object.assign(scan.event, { stage: before, stage_source: 'none' });
  }
  const back = readReturnLeg(parsed.map(({ event }) => event), (event) => event.return_state === 'under_way');
  const events = parsed.slice(0, 100).map(({ event }) => event);
  const summary = clean(parcel.status, 32);
  // The summary IZ is the page's whole delivery phase, the round and what follows it. The newest scan after a round,
  // when the map reads it as a missed delivery, a hold for collection or a delivery put off, says where the parcel is.
  const newest = parsed[0]?.mapped;
  const afterRound = summary === 'IZ' && newest && AFTER_ROUND.has(newest.stage)
    && parsed.slice(1).some((scan) => scan.mapped?.stage === 'out_for_delivery') ? newest : undefined;
  // The summary falls back to announced or accepted when a partner abroad files a later scan under acceptance, as a
  // parcel station abroad taking the parcel in after the round (ANI). The newest scan past those stages says where it is.
  const fromSummary = austrianPostSummaryStatus(summary);
  const behind = fromSummary && BEFORE_TRANSPORT.has(fromSummary.stage)
    ? parsed.find((scan) => scan.mapped && !BEFORE_TRANSPORT.has(scan.mapped.stage))?.mapped : undefined;
  const forward = afterRound ?? behind ?? fromSummary;
  // Once a scan sends the parcel back, the delivery the summary or the newest scan gives is its sender's.
  const reached = forward?.stage === 'delivered' || events.find((event) => event.stage)?.stage === 'returned';
  const mapped: ClassifiedStatus | undefined = back ? { status: 'exception', stage: reached ? 'returned' : 'exception' } : forward;
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Austrian Post lists the shipment without scans', { reason: 'listed' });
  const estimate = austrianPostShowsEstimate(summary, newestReason) ? estimateOf(parcel.estimatedDelivery) : null;
  // A later scan than the estimate's end leaves it stale.
  const expected = estimate && estimate.end >= parsed[0]!.timestamp ? estimate : null;
  const weight = typeof parcel.weight === 'number' && Number.isFinite(parcel.weight) && parcel.weight > 0 ? parcel.weight : null;
  // Whole centimetres; a missing side means the parcel was not measured.
  const sides = isRecord(parcel.dimensions) ? [parcel.dimensions.length, parcel.dimensions.width, parcel.dimensions.height] : [];
  const measured = sides.length === 3 && sides.every((side) => Number.isInteger(side) && (side as number) > 0 && (side as number) < 10_000);
  const status = mapped?.status ?? 'unknown';
  const deliveredAt = status === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  // The newest wording; a scan without any never gives the status text.
  const text = events.find((event) => event.description)?.description ?? null;
  return {
    status, ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: text, last_update: events[0]!.time!, expected_delivery: expected?.expected_delivery ?? null,
    ...(expected?.expected_delivery_from ? { expected_delivery_from: expected.expected_delivery_from } : {}),
    ...(weight === null ? {} : { weight_kg: weight }),
    ...(measured ? { dimensions_text: `${sides.join(' × ')} cm` } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(own && own !== number && !secondPlate ? { canonical_tracking_number: own } : {}),
    ...(inRomania && EURODIS_BARCODE.test(own) ? { delivery_carrier: 'fan-courier', delivery_tracking_number: own } : {}),
    events,
  };
}

export class AustrianPostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; timeoutMs?: number; userAgent?: string } = {}) {}

  async fetch(rawNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeAustrianPostNumber(rawNumber);
    const budgetMs = context.budgetMs ?? this.options.timeoutMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('Austrian Post timeout must be positive');
    context.signal?.throwIfAborted();
    const deadline = performance.now() + budgetMs;
    const query = `query { einzelsendung(sendungsnummer: "${number}") { sendungsnummer activeIdentityCode originalIdentityCode status weight dimensions { length width height } estimatedDelivery { startDate endDate startTime endTime } branchkey sendungsEvents { timestamp status reasontypecode trackingDesc eventPlaceName eventcountry eventpostalcode } } }`;
    try {
      const { bytes } = await fetchBounded(ENDPOINT, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) }, body: JSON.stringify({ query }),
      }, {
        provider: PROVIDER, maxBytes: 1_000_000, timeoutMs: Math.max(1, Math.floor(budgetMs)),
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, {
          ...init, signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]),
        }),
      });
      context.signal?.throwIfAborted();
      const payload = parseJsonBytes(bytes, PROVIDER);
      const result = parseAustrianPostResponse(payload, number);
      const branch = await this.pickupBranch(payload, result, deadline - performance.now(), context);
      return branch ? { ...result, pickup_point: branch.point,
        ...(branch.hours && result.current_stage === 'ready_for_pickup' ? { pickup_hours: branch.hours } : {}) } : result;
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError(PROVIDER, 'Austrian Post tracking endpoint is unavailable', { cause: error });
      const wait = error instanceof UpstreamHttpError ? quotaWaitMs(error) : undefined;
      if (wait !== undefined) throw new RateLimitedError(PROVIDER, wait, 'Austrian Post has spent the tracking quota of this address', { cause: error });
      throw error;
    }
  }

  /**
   * The branch, partner or pickup station a parcel waits at or was collected from: the reply gives its key, and the
   * website's directory its name, address and hours. The history stands without it.
   */
  private async pickupBranch(payload: unknown, result: CarrierResult, leftMs: number,
    context: TrackingContext): Promise<ReturnType<typeof austrianPostBranch>> {
    const parcel = isRecord(payload) && isRecord(payload.data) && isRecord(payload.data.einzelsendung) ? payload.data.einzelsendung : {};
    const key = clean(parcel.branchkey, 32);
    const waited = result.current_stage === 'ready_for_pickup'
      || (result.current_stage === 'delivered' && lastMovement(result.events ?? []) === 'ready_for_pickup');
    if (!BRANCH_KEY.test(key) || !waited || leftMs < 500) return null;
    try {
      const { bytes } = await fetchBounded(BRANCHES, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
        body: JSON.stringify({ query: `query { branch(branchKey: "${key}") { branchkey longname address { streetname streetnumber postalcode city } isactive standardstorehours { dayofweek ${OPENING} } storehourexceptions { exceptiondate ${OPENING} } } }` }),
      }, {
        provider: PROVIDER, maxBytes: 100_000, timeoutMs: Math.min(BRANCH_TIMEOUT_MS, Math.floor(leftMs)),
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, {
          ...init, signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]),
        }),
      });
      return austrianPostBranch(parseJsonBytes(bytes, PROVIDER), key);
    } catch {
      context.signal?.throwIfAborted();
      return null;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AustrianPostTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'austrian-post', steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeAustrianPostNumber(number))),
  };
};
