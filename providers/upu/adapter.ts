
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import { listsNewestFirst } from '../../core/result/order.js';
import type { Stage } from '../../core/status/index.js';
import { runSteps } from '../../core/runner/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { postalCountryZone } from '../../core/time/zones.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { inwardZone } from '../../carriers/china-post/parser.js';
import { exchangeOfficeZone } from '../../places/exchangeOffices.js';
import { classifyEvent, isNotice, numberOf, result, text } from '../shared/result.js';

const SOURCE = 'UPU';
export const UPU_BUDGET_MS = 8_000;
const MAX_EVENTS = 1_000;
const MAX_RECORDS = 10;
const DAY_MS = 86_400_000;
const STAGES: Record<string, Stage> = {
  EMA: 'accepted', EMB: 'in_transit', EMC: 'in_transit', EMD: 'in_transit',
  EDA: 'customs', EDB: 'customs', EDC: 'in_transit',
  EXA: 'customs', EXB: 'customs', EXC: 'in_transit', EMH: 'failed_attempt', EMI: 'delivered',
  // "Import terminated": the destination stopped the import, as after a customs refusal; the item goes back or is held.
  EDX: 'exception',
};

/** The wall time: the wire offset was contradicted by a destination operator. */
function localTime(value: unknown): string {
  if (typeof value !== 'string') throw new SchemaError(SOURCE, 'UPU event has no date');
  const wcf = /^\/Date\((-?\d+)([+-])(\d{2})(\d{2})\)\/$/.exec(value);
  let date: DateTime;
  if (wcf) {
    const hours = Number(wcf[3]);
    const minutes = Number(wcf[4]);
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) {
      throw new SchemaError(SOURCE, 'UPU event has an invalid offset');
    }
    const offset = (wcf[2] === '+' ? 1 : -1) * (hours * 60 + minutes);
    date = DateTime.fromMillis(Number(wcf[1]), { zone: 'UTC' }).plus({ minutes: offset });
  } else {
    // Documented ISO replies still do not establish the event's true zone.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)) {
      throw new SchemaError(SOURCE, 'UPU event has an invalid date');
    }
    date = DateTime.fromISO(value, { setZone: true, zone: 'UTC' });
  }
  if (!date.isValid || date.year < 1900 || date.year > 2200) throw new SchemaError(SOURCE, 'UPU event has an invalid date');
  return date.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

// The scans of the post that sends the item, and those of the post that delivers it, by UPU's event codes.
const OUTWARD = new Set(['EMA', 'EMB', 'EMC', 'EXA', 'EXB', 'EXC', 'EXD', 'EXX']);
const INWARD = new Set(['EMD', 'EDA', 'EDB', 'EDC', 'EDD', 'EDE', 'EDF', 'EDG', 'EDH', 'EDX', 'EME', 'EMF', 'EMG', 'EMH', 'EMI']);

/** The countries a record has the item leave and reach. */
function routeOf(record: Record<string, unknown>): readonly string[] {
  return [record.OriginCountryCd, record.DestinationCountryCd].filter((code): code is string => typeof code === 'string');
}

/** `wall` read on `zone`, or null for one the zone's clock skips. */
function onZone(wall: string, zone: string | null): string | null {
  const placed = zone ? isoTime(wall, zone) : null;
  return placed?.iso.startsWith(wall) ? placed.iso : null;
}

/** A UPU office code ("GBLALA", "FRCDG1"). */
const OFFICE = /^[A-Z]{5}[A-Z0-9]$/;

/**
 * The one clock a country's post writes this record on: another than its country's for some posts' scans of an arriving
 * item (`inwardZone`), and none for the rest of Argentina's, which no source settles.
 */
function postZone(country: string, wall: string, arriving: boolean): string | null {
  const inward = arriving ? inwardZone(country, wall) : null;
  return inward ?? (country === 'AR' ? null : postalCountryZone(country));
}

/**
 * Puts each scan on the clock of the office that wrote it:
 * - at an office whose code names a country on the item's route, that country's clock, or its town's by the airport
 *   the code names ("USLAXA"): a Sydney office's wall clock was Australia Post's own instant on Sydney time;
 * - at an office named by its postcode or its customs code, or by nothing, the one clock its post keeps: the issuer's
 *   for the scans of the sending side, the other country's for those of the delivering side. China's postings and
 *   export scans are on China Post's own instants so. An item posted elsewhere than at its issuer's has none.
 * A returned item leaves the country it reached under the sending side's codes and is delivered under the other's, so
 * neither has an instant by its side once the item turned back. Nor has a scan at any other office, or one its clock
 * would date after it was read.
 */
function dateScans(events: CarrierEvent[], number: string, routes: readonly Record<string, unknown>[]): void {
  const issuer = number.slice(-2);
  const route = new Set(routes.flatMap(routeOf));
  const reached = [...route].filter((country) => country !== issuer);
  const posted = routes.every(({ OriginCountryCd: origin }) => typeof origin !== 'string' || origin === issuer);
  const wallOf = (event: CarrierEvent) => Date.parse(`${event.local_time}Z`);
  const inward = (event: CarrierEvent) => INWARD.has(event.provider_code!);
  const firstInward = Math.min(...events.filter(inward).map(wallOf));
  const turned = Math.min(...events.filter((event) => inward(event)
    ? OFFICE.test(event.location ?? '') && event.location!.startsWith(issuer) && reached.length > 0
    : OUTWARD.has(event.provider_code!) && wallOf(event) >= firstInward + DAY_MS).map(wallOf));
  for (const event of events) {
    const wall = event.local_time!;
    const office = event.location ?? '';
    const country = office.slice(0, 2);
    const arriving = inward(event);
    const place = (zone: string | null, basis: string) => {
      const time = onZone(wall, zone);
      if (time && Date.parse(time) <= Date.now() + CLOCK_SKEW_MS) Object.assign(event, { time, time_zone: zone, time_zone_basis: basis });
    };
    if (route.has(country) && OFFICE.test(office)) {
      place(postZone(country, wall, arriving) ?? (country === 'AR' ? null : exchangeOfficeZone(office)), 'place');
      continue;
    }
    // An office code of a country off the route.
    if (!posted || wallOf(event) >= turned || (OFFICE.test(office) && countryCode(country) === country)) continue;
    if (OUTWARD.has(event.provider_code!)) place(postZone(issuer, wall, false), 'carrier');
    else if (arriving && reached.length === 1) place(postZone(reached[0]!, wall, true), 'destination');
  }
}

export function parseUpuResponse(payload: unknown, trackingNumber: string): CarrierResult {
  const number = numberOf(trackingNumber);
  if (Array.isArray(payload) && payload.length === 0) throw new NotFoundError(SOURCE, 'UPU has no available history');
  // One record per origin and destination pair the item was reported under: an
  // export reported with the origin country as destination comes as a second
  // record of the same item. Every record must name the requested item.
  if (!Array.isArray(payload) || payload.length > MAX_RECORDS
    || !payload.every((record) => isRecord(record) && record.ID === number && Array.isArray(record.Events))) {
    throw new SchemaError(SOURCE, 'UPU has no matching shipment history');
  }
  const rows = payload.flatMap((record: Record<string, unknown> & { Events: unknown[] }) => record.Events);
  if (rows.length > MAX_EVENTS) throw new SchemaError(SOURCE, 'UPU has no matching shipment history');
  const events: CarrierEvent[] = [];
  for (const raw of rows) {
    if (!isRecord(raw) || typeof raw.EventCd !== 'string' || !/^[A-Z0-9]{2,8}$/.test(raw.EventCd)) {
      throw new SchemaError(SOURCE, 'UPU returned an invalid event');
    }
    const description = text(raw.EventNm);
    // DLV means a forecast, not final delivery. Do not let it advance freshness.
    if (raw.EventCd === 'DLV' || /\b(?:estimated|expected|predicted) delivery\b/i.test(description)) continue;
    if (!description || isNotice(description)) throw new SchemaError(SOURCE, 'UPU returned no event label');
    const mapped = STAGES[raw.EventCd];
    const classified = mapped ? { stage: mapped, stage_source: 'carrier_map' } : classifyEvent(description);
    const location = text(raw.EventLocation);
    const wall = localTime(raw.EventDT);
    events.push({ local_time: wall, provider_code: raw.EventCd,
      description, ...classified,
      ...(location ? { location } : {}),
    });
  }
  if (!events.length) throw new NotFoundError(SOURCE, 'UPU has no actual tracking scans');
  // The response is oldest first, by its wall times. The scans with an instant are then sorted by it among
  // themselves: an arrival abroad can show an earlier clock than the departure. Numeric State is not a scan.
  const unique = [...new Map(events.map((event) => [JSON.stringify([
    event.local_time, event.provider_code, event.location, event.description,
  ]), event])).values()];
  if (listsNewestFirst(unique) === false) unique.reverse();
  unique.sort((a, b) => String(b.local_time).localeCompare(String(a.local_time)));
  dateScans(unique, number, payload);
  const dated = unique.filter((event) => event.time).sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  unique.forEach((event, at) => { if (event.time) unique[at] = dated.shift()!; });
  const projected = { ...result(unique, SOURCE, true), events: unique };
  return { ...projected, last_update_local: projected.events?.[0]?.local_time,
    tracking_source: 'structured-web-response' };
}

export const adapter: AdapterFactory = (environment) => ({
  id: SOURCE,
  steps: ['direct'],
  async track(input, context) {
    const number = numberOf(input.number);
    if (!isValidS10TrackingNumber(number)) throw new InvalidInputError(SOURCE, 'UPU requires a checksum-valid postal S10 number');
    const budgetMs = Math.min(context?.budgetMs ?? UPU_BUDGET_MS, UPU_BUDGET_MS);
    if (!Number.isFinite(budgetMs) || budgetMs < 1) throw new TypeError('UPU timeout must be positive');
    context?.signal?.throwIfAborted();
    return runSteps({ carrier: SOURCE, budgetMs, signal: context?.signal, recorder: environment.recorder }, [{
      id: 'direct',
      run: async ({ remainingMs, signal }) => {
        const { bytes } = await fetchBounded(
          `https://globaltracktrace.ptc.post/gtt.api/service.svc/rest/ItemTTWithTrans/${number}/EN`,
          { headers: { 'User-Agent': userAgentOf(environment.userAgent) } },
          { provider: SOURCE, timeoutMs: Math.max(1, Math.floor(remainingMs)), maxBytes: 2_000_000,
            fetcher: (url, init) => (environment.fetcher ?? fetch)(url, {
              ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
            }),
          },
        );
        // The observed unknown/expired lookup is HTTP 200 with no body.
        if (!decodeText(bytes).trim()) throw new NotFoundError(SOURCE, 'UPU has no available history');
        return parseUpuResponse(parseJsonBytes(bytes, SOURCE), number);
      },
    }]);
  },
});
