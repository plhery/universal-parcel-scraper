
/**
 * Postal Ninja (postal.ninja), an opt-in universal aggregator.
 *
 * Transport: TRAWL verifies through the embedded widget on `/en/tools`, then
 * opens the normal results page for its verified handle and captures the full
 * `/track/get` response. Local Chromium without TRAWL retains compact widget
 * capture. The main entry form has a separate verification gate.
 * The provider is disabled by default; selecting `Postal Ninja` in `providers`
 * puts it in the chain before 17TRACK.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { ChallengeError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { runSteps } from '../../core/runner/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { relayedWordingStage } from '#status-maps';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import type { TrawlClient, TrawlScrapeResponse } from '../../core/transport/index.js';
import { scrapeUniversalPage, type UniversalBrowserOptions } from '../../core/transport/browser.js';
import { isRecord } from '../../core/types.js';
import { capturedBodies, captureFailure, loadCapture, type CaptureSpec } from '../shared/capture.js';
import { classifyEvent, event, isNotice, numberOf, place, result, text, type UniversalSource } from '../shared/result.js';
import { courierZone, universalCarrierHints } from '../shared/hints.js';
import {
  borrowsRoutingZone, cainiaoNotice, cainiaoStampCopies, carrierHomeZone, dayAlone, destinationLeg, formerCopies, itemRoute, originLeg, PLACED_CLOCKS, royalMailLeavesFor, royalMailPartnerScanWall, serviceZone, wallClock,
  type Zoned,
} from './clocks.js';

const SOURCE: UniversalSource = 'Postal Ninja';
const GET_API = 'https://postal.ninja/track/get';
const CHECK_API = 'https://postal.ninja/track/check';
const MAX_EVENTS = 1000;
/** How far a scan may run ahead of the reply's last read of the carrier: some scanners run early. */
const CLOCK_SKEW_MS = 3_600_000;
/** The furthest a wall clock runs ahead of UTC (UTC+14). */
const EARLIEST_ZONE_MS = 14 * 3_600_000;
/** A pickup deadline Postal Ninja lists among the scans (PostNord's "Last day to pickup", Posten Norge's "Last day for retrieval"). */
const DEADLINE = /^last day\b/i;
/** The states whose history the provider considers established. */
const TRACKED_STATES = ['TRACKING', 'FINISHED', 'STOPPED', 'ARCHIVED'];

/**
 * Postal Ninja also lists the arrival time GLS's page heads its tracker with, "Delivered on", to the minute. It is the
 * time of a scan the feed has beside it, and GLS gives it for a parcel left at a ParcelShop too, days before the
 * recipient collects it: that scan says which.
 */
function isGlsArrivalLabel(scans: readonly { service: string; dt: string; description: string }[], index: number): boolean {
  const { service, dt, description } = scans[index]!;
  return /^GLS\b/i.test(service) && /^delivered on:?$/i.test(description)
    && scans.some((scan, other) => other !== index && scan.service === service && scan.dt.slice(0, 16) === dt.slice(0, 16) && scan.description !== description);
}

function isMatchingResultPage(page: TrawlScrapeResponse, number: string): boolean {
  return page.capturedResponses.some((entry) => {
    if (entry.url !== GET_API || entry.status !== 200 || !entry.body || entry.truncated || entry.base64Encoded) return false;
    let payload: unknown;
    try { payload = JSON.parse(entry.body); } catch { return false; }
    return isRecord(payload) && payload.status === 'FOUND' && isRecord(payload.track)
      && payload.track.tc === number && payload.track.hid === payload.hid
      && typeof payload.hid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(payload.hid)
      && page.url === `https://postal.ninja/en/track#/${payload.hid}`;
  });
}

/**
 * Whether Postal Ninja's newest reply about the number, in arrival order, says it is still
 * searching its couriers and has shown no scan: the submission's `PROCESSING`, or a `FOUND`
 * reply still `inProgress` with no event. A number no carrier is named for can take longer
 * than the lookup's budget, so the capture ends before the results page could load.
 */
function stillSearching(page: TrawlScrapeResponse, number: string): boolean {
  let searching = false;
  for (const entry of page.capturedResponses) {
    if ((entry.url !== GET_API && entry.url !== CHECK_API) || entry.status !== 200 || !entry.body) continue;
    let payload: unknown;
    try { payload = JSON.parse(entry.body); } catch { continue; }
    if (!isRecord(payload)) continue;
    if (payload.status === 'PROCESSING' && payload.tc === number) searching = true;
    else if (payload.status === 'FOUND' && isRecord(payload.track) && payload.track.tc === number) {
      const { events, firstEv, lastEv } = payload.track;
      searching = payload.inProgress === true && firstEv == null && lastEv == null && !(Array.isArray(events) && events.length);
    }
  }
  return searching;
}

export function parsePostalNinjaResponse(payload: unknown, trackingNumber: string, timezone: string | null = null,
  carrier: string | null = null): CarrierResult {
  const number = numberOf(trackingNumber);
  if (!isRecord(payload) || payload.status !== 'FOUND' || !isRecord(payload.track)
    || payload.track.tc !== number || payload.track.hid !== payload.hid
    || typeof payload.hid !== 'string' || !payload.hid
    || !TRACKED_STATES.includes(String(payload.track.state))) {
    throw new SchemaError(SOURCE, 'Postal Ninja has no matching shipment history');
  }
  // The embedded widget requests compact:true, which supplies only the first
  // and latest scan. Full /track/get responses instead carry events[].
  const rawEvents = payload.track.events === undefined
    ? [payload.track.firstEv, payload.track.lastEv].filter((value) => value != null)
    : payload.track.events;
  if (!Array.isArray(rawEvents) || rawEvents.length > MAX_EVENTS) throw new SchemaError(SOURCE, 'Postal Ninja returned invalid events');
  // Postal Ninja supplies events oldest first. Its dt values are wall times
  // without a zone, on a clock that depends on the service that reports the
  // scan (ds): UTC for some, the service's home zone wherever the scan
  // happened for others, the scanning office's for most. A scan is placed on
  // its service's established clock (clocks.ts). The scanning office's counts
  // only in a full history that service reports alone, and for a postal item
  // one that stays in its country: beside other services, a service can relay
  // their scans at their clocks or at none. Explicit offsets, when present,
  // are persisted as they are, but for the UTC suffix Postal Ninja writes on
  // some services' wall clocks (wallClock).
  const destination = text(payload.track.destCn) || null;
  const services = new Set((rawEvents as unknown[]).map((raw) => isRecord(raw) ? text(raw.ds) : ''));
  // The services that reported the scans are discovery hints, as other providers' carrier names. Each scan names
  // its service (reporting_carrier), and a service in the catalog whose map reads its wording whole stages it, as
  // the carrier's own adapter would (relayedWordingStage): Postal Ninja relays the wording without the code.
  const hints = universalCarrierHints([...services].filter(Boolean).slice(0, 20), number);
  // A service in the catalog is named on its scans even past the hints' first ten names or their characters,
  // so no scan takes a stage from a carrier it does not name.
  const named = new Set([...hints.reported_carriers, ...[...services].filter((service) => service.length <= 80 && carrierIdFromName(service))]);
  const serviceStage = (service: string, description: string) => {
    const carrier = carrierIdFromName(service);
    return carrier ? relayedWordingStage(carrier, description) : undefined;
  };
  const route = itemRoute(number, destination);
  const journey = { number, destination, fallback: timezone ?? carrierHomeZone(carrier), services,
    ...(payload.track.events !== undefined ? { wordings: (rawEvents as unknown[]).map((raw) => isRecord(raw) ? text(raw.dsc) : '') } : {}),
    alone: payload.track.events !== undefined && services.size === 1
      && (!isValidS10TrackingNumber(number) || number.slice(-2) === destination) };
  // A scan's leg, among its service's: its origin's clock, the destination's, or neither established.
  type Leg = 'origin' | 'destination' | 'other';
  const scans: { wall: string | null; service: string; leg: Leg; location: string; zone: Zoned | null | false; event: Omit<CarrierEvent, 'local_time'> }[] = [];
  // The destination Royal Mail's scan leaving the UK has left for, whose post's scans the later ones are.
  let leftFor: string | null = null;
  const listed = (rawEvents as unknown[]).map((raw) => isRecord(raw)
    ? { service: text(raw.ds), dt: typeof raw.dt === 'string' ? raw.dt : '', location: text(raw.loc), description: text(raw.dsc) }
    : { service: '', dt: '', location: '', description: '' });
  // The copies of Spring GDS's local scans Postal Ninja made before it gave the feed's digits, which it keeps beside the new ones.
  const former = formerCopies(listed, carrier);
  // Cainiao's copies of the feed's UTC stamps, at their UTC digits.
  const stampCopies = cainiaoStampCopies(listed, carrier);
  for (const [index, raw] of (rawEvents as unknown[]).entries()) {
    if (!isRecord(raw)) throw new SchemaError(SOURCE, 'Postal Ninja returned an invalid event');
    const description = text(raw.dsc);
    if (!description || isNotice(description) || DEADLINE.test(description)) continue;
    if (typeof raw.dt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?/.test(raw.dt)
      || !DateTime.fromISO(raw.dt, { zone: 'UTC' }).isValid) throw new SchemaError(SOURCE, 'Postal Ninja returned an invalid event date');
    if (former.has(index) || isGlsArrivalLabel(listed, index)) continue;
    const service = text(raw.ds);
    const partner = royalMailPartnerScanWall(service, raw.dt, leftFor);
    leftFor ??= royalMailLeavesFor(service, description, destination);
    const wall = partner ?? (stampCopies.has(index) ? `${raw.dt}Z` : wallClock(service, raw.dt, text(raw.loc), description, carrier, route));
    const located = place(raw.loc);
    const reporting = { ...(located ? { location: located } : {}), ...(named.has(service) ? { reporting_carrier: service } : {}) };
    if (/(?:Z|[+-]\d{2}:\d{2})$/.test(wall)) {
      const parsed = event(wall, description, serviceStage(service, description));
      if (parsed) scans.push({ wall: null, service, leg: 'other', location: '', zone: null, event: { ...parsed, ...reporting } });
    } else {
      const classified = classifyEvent(description, serviceStage(service, description));
      const { stage } = classified;
      // Its clock is read from the location as Postal Ninja gives it, a label that names no place included.
      const scan = { service, description, wall, location: text(raw.loc), delivered: stage === 'delivered', ...(stage ? { stage } : {}) };
      const leg: Leg = originLeg(scan, destination) ? 'origin' : destinationLeg(scan) ? 'destination'
        : cainiaoNotice(scan) ? [...scans].reverse().find((earlier) => earlier.service === service)?.leg ?? 'other' : 'other';
      // A step its carrier dates by the day alone keeps the day, which no zone places.
      const day = dayAlone(service, wall);
      scans.push({ wall: day ?? wall, service, leg, location: scan.location, zone: partner || day ? false : serviceZone(scan, journey),
        event: { description, ...classified, ...reporting } });
    }
  }
  const readAt = Date.parse(text(payload.track.lastFetch));
  // A service on its places' clocks has its scans dated by them as its carrier's adapter dates its own, the
  // destination giving the clock of a scan that names no place.
  const placedTimes = new Map<number, CarrierEvent>();
  for (const [service, carrierId] of PLACED_CLOCKS) {
    const indexes = scans.flatMap((scan, index) => scan.service === service && scan.wall !== null && scan.zone !== false ? [index] : []);
    if (!indexes.length) continue;
    const dated = dateLocalClocks(carrierId, { ...(destination ? { destination_country: destination } : {}),
      events: indexes.map((index): CarrierEvent => {
        const { wall, location, event } = scans[index]!;
        return { local_time: wall!, ...(location ? { location } : {}), ...(typeof event.stage === 'string' ? { stage: event.stage } : {}) };
      }) }, Number.isNaN(readAt) ? undefined : readAt).events ?? [];
    indexes.forEach((index, at) => { const scan = dated[at]; if (scan?.time) placedTimes.set(index, scan); });
  }
  // A scan whose service's clock is unknown here borrows a zone: that of the
  // nearest earlier scan of the same service with an established one, else of
  // the nearest later one, else the carrier's, unless a USPS scan would borrow
  // a zone outside the US (borrowsRoutingZone), else, in a history the service
  // reports alone, the one its name gives. This is a guess, which keeps a reply
  // dated when its newest scan names no place. A scan whose hour is unknown
  // (false) keeps its wall time. A deduced instant names its zone and how it was
  // chosen; a UTC stamp is the instant itself.
  const zoneAt = (index: number, wall: string): Zoned | null => {
    const { zone, service, leg } = scans[index]!;
    if (zone !== null) return zone || null;
    // A service's scans on its origin's clock (a post's copies of the origin post's, Cainiao's in China), or Cainiao's in the
    // destination, borrow among themselves.
    const established = (other: typeof scans[number]) => other.service === service && other.leg === leg
      && other.zone ? other.zone.zone : null;
    const borrowed = (zone: string): Zoned => ({ zone, basis: 'neighbour' });
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) { const zone = established(scans[earlier]!); if (zone) return borrowed(zone); }
    for (let later = index + 1; later < scans.length; later += 1) { const zone = established(scans[later]!); if (zone) return borrowed(zone); }
    if (timezone) return borrowsRoutingZone(service, timezone, leg === 'origin' ? null : destination) ? { zone: timezone, basis: 'carrier' } : null;
    const home = journey.alone ? courierZone(service, number, wall) : null;
    return home ? { zone: home, basis: 'carrier' } : null;
  };
  const events = scans.map((scan, index): CarrierEvent => {
    if (scan.wall === null) return scan.event;
    if (PLACED_CLOCKS.has(scan.service)) {
      const dated = placedTimes.get(index);
      const instant = dated ? DateTime.fromISO(String(dated.time), { setZone: true }) : null;
      if (!dated || !instant?.isValid) return { local_time: scan.wall, ...scan.event };
      const named = !dated.time_zone || dated.time_zone === 'UTC' ? {} : { time_zone: dated.time_zone, time_zone_basis: dated.time_zone_basis };
      return { time: instant.toUTC().toISO(), ...named, ...scan.event };
    }
    const placed = zoneAt(index, scan.wall);
    const instant = placed ? firstOccurrence(DateTime.fromISO(scan.wall, { zone: placed.zone })) : null;
    if (!placed || !instant?.isValid) return { local_time: scan.wall, ...scan.event };
    const named = placed.zone === 'UTC' ? {} : { time_zone: placed.zone, time_zone_basis: placed.basis };
    return { time: instant.toUTC().toISO(), ...named, ...scan.event };
  }).reverse();
  // A deadline is no scan, and placed it would be the parcel's newest instant.
  // Besides those it names, a row dated after Postal Ninja last read the
  // carrier (lastFetch) is one. A wall time is after that read only when it
  // is in every zone.
  const after = (scan: CarrierEvent) => (scan.time ? Date.parse(scan.time)
    : Date.parse(`${String(scan.local_time)}Z`) - EARLIEST_ZONE_MS) > readAt + CLOCK_SKEW_MS;
  const kept = events.filter((scan) => !after(scan));
  // Postal Ninja words a line's first scan with the parcel in hand "Received by carrier", the step others word
  // "Accepted by carrier" at the same second. Before any scan moved the parcel it is the acceptance; after one, the
  // shared rules' transit stands.
  const first = [...kept].reverse().find((scan) => scan.stage && scan.stage !== 'registered' && scan.stage !== 'pending');
  if (first?.stage === 'in_transit' && /^received by carrier[.!]?$/i.test(first.description ?? '')) first.stage = 'accepted';
  // Services on different clocks interleave in Postal Ninja's order. Once
  // every scan has an instant, they are ordered by it.
  return { ...result(kept, SOURCE, kept.some((scan) => !scan.time)), ...(destination && /^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}), ...hints };
}

export interface PostalNinjaOptions extends Omit<UniversalBrowserOptions, 'signal'> {
  trawl?: TrawlClient | null;
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
}

export class PostalNinjaTracker {
  constructor(readonly options: PostalNinjaOptions = {}) {}

  async fetch(trackingNumber: string, budgetMs?: number, timezone: string | null = null, signal?: AbortSignal,
    carrier: string | null = null): Promise<CarrierResult> {
    const number = numberOf(trackingNumber);
    const timeoutMs = budgetMs ?? this.options.timeoutMs ?? 45_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) throw new TypeError('Postal Ninja timeout must be between 1 and 60000 ms');
    let handle: string | undefined;
    const responseError = (payload: unknown): Error | undefined => {
      if (!isRecord(payload)) return;
      if (payload.tc === number && payload.status === 'PROCESSING' && typeof payload.hid === 'string' && payload.hid) {
        handle = payload.hid;
      }
      if (payload.status === 'CHLNG_REQ' && (payload.tc === number || (handle && payload.hid === handle))) {
        return new ChallengeError(SOURCE, 'Postal Ninja browser verification did not complete');
      }
      if (payload.status === 'UNTRACEABLE' && payload.tc === number) {
        return new NoHistoryError(SOURCE, 'Postal Ninja cannot track this number');
      }
      if (payload.status === 'FOUND' && isRecord(payload.track) && payload.track.tc === number
        && typeof payload.hid === 'string' && payload.hid && payload.track.hid === payload.hid
        && payload.track.state === 'NO_INFO' && !payload.inProgress) {
        return new NoHistoryError(SOURCE, 'Postal Ninja has no available tracking history');
      }
      return undefined;
    };
    return runSteps({ carrier: SOURCE, budgetMs: timeoutMs, signal, recorder: this.options.recorder }, [{
      id: 'trawl', enabled: Boolean(this.options.trawl),
      run: async ({ remainingMs, signal }) => {
        const spec: CaptureSpec = {
          source: SOURCE, url: `https://postal.ninja/en/tools#trawl-number=${number}`,
          apiUrl: GET_API, additionalApiUrls: [CHECK_API], budgetMs: remainingMs, fetcher: this.options.fetcher, signal,
          acceptResultPage: (page) => isMatchingResultPage(page, number),
        };
        const page = await loadCapture(this.options.trawl ?? null, spec);
        // Learn the submission's handle before interpreting a handle-only
        // retrieval challenge. Read history newest first to skip polling.
        let submissionError: Error | undefined;
        for (const body of [...capturedBodies(page, { ...spec, apiUrl: CHECK_API })].reverse()) {
          let payload: unknown;
          try { payload = JSON.parse(body); } catch { continue; }
          submissionError = responseError(payload) ?? submissionError;
        }
        let pending: Error | undefined;
        for (const body of capturedBodies(page, spec)) {
          let payload: unknown;
          try { payload = JSON.parse(body); } catch { continue; }
          const error = responseError(payload);
          if (error) throw error;
          // The compact widget response establishes the parcel's handle. A
          // TRAWL success must include the normal page's full history; otherwise
          // fallback providers should get a chance to return the missing scans.
          if (isRecord(payload) && isRecord(payload.track) && !Array.isArray(payload.track.events)) continue;
          try { return parsePostalNinjaResponse(payload, number, timezone, carrier); }
          catch (error) { if (error instanceof SchemaError) pending ??= error; else throw error; }
        }
        // Postal Ninja still searching, with no scan to show, has no history for the number yet.
        throw submissionError ?? pending ?? (stillSearching(page, number)
          ? new NoHistoryError(SOURCE, 'Postal Ninja was still searching for the shipment', { reason: 'still_searching' })
          : captureFailure(page, spec));
      },
    }, {
      id: 'browser',
      // A failed TRAWL attempt proceeds to the next universal provider. Do
      // not spend another browser budget on the known-unreliable Chromium path.
      enabled: !this.options.trawl,
      run: ({ remainingMs, signal }) => scrapeUniversalPage({ executablePath: this.options.executablePath, timeoutMs: Math.max(1, Math.floor(remainingMs)), signal }, {
        name: SOURCE, url: 'https://postal.ninja/en/tools', responseUrl: 'https://postal.ninja/track/get',
        responseErrors: {
          'https://postal.ninja/track/check': responseError,
          'https://postal.ninja/track/get': responseError,
        },
        submit: async (page) => {
          // The official embedded widget uses an automatic browser check. The
          // main tracking page can instead require an interactive challenge.
          const form = page.frameLocator('iframe[title="Package tracking widget"]').locator('form.tracker');
          await form.locator('input[type="text"]').fill(number);
          const save = form.locator('input[type="checkbox"]');
          if (await save.count()) await save.uncheck();
          await form.locator('button[type="submit"]').click();
        },
      }, (payload) => parsePostalNinjaResponse(payload, number, timezone, carrier)),
    }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostalNinjaTracker({
    trawl: environment.trawl, fetcher: environment.fetcher,
    executablePath: environment.browserExecutablePath ?? undefined,
    recorder: environment.recorder,
  });
  return {
    id: SOURCE,
    steps: [environment.trawl ? 'trawl' : 'browser'],
    track: (input, context) => tracker.fetch(input.number, context?.budgetMs, input.timezone ?? null, context?.signal, input.carrier ?? null),
  };
};
