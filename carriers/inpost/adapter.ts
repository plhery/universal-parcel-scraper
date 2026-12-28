
import { accepted, lookupBudget, readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { pickupHours, type PickupHours } from '../../core/result/pickupHours.js';
import { runSteps } from '../../core/runner/index.js';
import { PointDirectory } from '../../core/runner/pointDirectory.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { countryTimeZone } from '../../core/time/zones.js';
import { isRecord } from '../../core/types.js';
import { classifyInpostStatus, keepsInpostStage, startsInpostReturn } from './status.js';
import { awaitsInpostDelivery, INPOST_UK_SUMMARY, inpostUkSummaryBody, parseInpostUkExpectedDay } from './expected.js';
import {
  inpostDeadline, inpostTarget, needsInpostPickup, parseInpostPickup, parseInpostPoint, placeInpostWait,
} from './pickup.js';
import { inpostClock } from './clock.js';
import { INPOST_UK_NUMBER } from './number.js';
import { parseInpostShipxSummary } from './shipx.js';
import { fetchInpostUk, INPOST_UK_BROWSER_MS, type InpostUkParcel } from './uk.js';

// Protocol provenance:
// - Prior art (structure + vocabulary, verified independently below, MIT):
//   https://github.com/ha-parcel-integrations/ha-inpost (const.py,
//   parcels.py normalize_tracking_parcel/TRACKING_STATUS_MAP, tests).
//   Two public surfaces exist: the ShipX tracking endpoint
//   (api-shipx-pl.easypack24.net, keyless) and the inposteasy.com
//   per-country hubs below. ShipX can enrich a hub-confirmed collection
//   with its pickup point or confirm current state after a parcel-specific
//   hub failure; its smaller coverage never replaces hub history.
// - Unknown or expired numbers return an identity-bound NOT_FOUND problem,
//   optionally JSON-encoded inside the tracking-error wrapper's detail field.
// - The public cross-border status vocabulary lives in status.ts.
const TRACKING_ENDPOINT = 'https://inposteasy.com/api/tracking';
const PICKUP_ENDPOINT = 'https://api-shipx-pl.easypack24.net/v1/tracking';
// InPost Italy's own ShipX, which its page reads: the Polish one does not know a parcel for Italy.
const ITALIAN_PICKUP_ENDPOINT = 'https://api-shipx-it.easypack24.net/v1/tracking';
/** The public list of lockers and shops behind InPost's map, by the country of the point. */
const POINTS = new Map([['PL', 'https://api-pl-points.easypack24.net/v1/points'], ['IT', 'https://api-it-points.easypack24.net/v1/points']]);
const DEFAULT_TIMEOUT_MS = 15_000;
/** The most time each optional request about a pickup point takes, and the least it is worth starting with. */
const POINT_MS = 2_000;
const LEAST_POINT_MS = 500;
/** The pause `fetchBounded` takes before its one retry of a failed request. */
const TRANSIENT_RETRY_DELAY_MS = 1_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_EVENTS_TO_RETURN = 20;
// Accepted at the Logistics Centre.
const FIRST_RECEIPT = 'MMD.1001';

function statusCode(value: unknown): string {
  return clean(value, 32).toLocaleUpperCase('en-US');
}

export function normalizeInpostTrackingNumber(raw: string): string {
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!/^\d{24}$/.test(value) && !INPOST_UK_NUMBER.test(value)) {
    throw new InvalidInputError('InPost', 'InPost tracking requires a 24-digit, JJD/JD legacy, 8YDR or Yodel identifier');
  }
  return value;
}

function isNotFoundProblem(payload: unknown, trackingNumber: string): boolean {
  if (!isRecord(payload) || payload.status !== 404
    || payload.instance !== `/api/tracking/${trackingNumber}`) return false;
  if (payload.type === '/errors/external/not-found' && payload.title === 'NOT_FOUND') return true;
  if (payload.type !== '/errors/external/tracking-error' || typeof payload.detail !== 'string') return false;
  try {
    const nested: unknown = JSON.parse(payload.detail.replace(/^Tracking client failed\. /, ''));
    return isRecord(nested) && nested.type === '/errors/external/not-found'
      && nested.title === 'NOT_FOUND' && nested.status === 404 && nested.instance === payload.instance;
  } catch {
    return false;
  }
}

function isHubTrackingFailure(error: unknown, number: string): boolean {
  if (!(error instanceof UpstreamHttpError) || error.status !== 500
    || error.retryAfterMs || error.diagnostics?.body_read !== 'complete') return false;
  try {
    const problem: unknown = JSON.parse(error.diagnostics.body_excerpt ?? '');
    return isRecord(problem) && problem.type === '/errors/external/tracking-error'
      && problem.status === 500 && problem.instance === `/api/tracking/${number}`;
  } catch { return false; }
}

/** One scan as an InPost tracker words it: its code, its wording, its clock and its place. */
interface InpostScan { code: string; wording: string; time: unknown; place: string }
interface StagedScan { event: CarrierEvent; code: string; classified?: ClassifiedStatus; timestamp: number }

/**
 * Scans newest first, each once and staged by its code, and the parcel's current stage from its status code. The hub
 * and InPost UK's own tracker share the codes.
 */
function stageInpostScans(scans: readonly InpostScan[], code: string): { parsed: StagedScan[]; current?: ClassifiedStatus } {
  const parsed: StagedScan[] = [];
  const seen = new Set<string>();
  for (const scan of scans) {
    const eventClassified = classifyInpostStatus(scan.code);
    // Observed event datetimes carry explicit offsets; require them rather than
    // assigning a zone to a multi-country lane (PL/IT/PT/GB hubs share this API).
    const time = inpostClock(scan.time);
    const description = scan.wording || scan.code;
    if (!time || !description) continue;
    const identity = `${time.iso}\u0000${description}\u0000${scan.code}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    parsed.push({
      // An unmapped code keeps no stage: the sync classifies the wording and
      // records where the stage came from instead of assuming movement here.
      event: {
        time: time.iso,
        location: /^null\b/i.test(scan.place) ? '' : scan.place,
        description,
        ...(scan.code ? { provider_code: scan.code } : {}),
        ...(eventClassified ? { stage: eventClassified.stage } : {}),
        ...(startsInpostReturn(scan.code) ? { return_state: 'under_way' as const } : {}),
      },
      code: scan.code,
      ...(eventClassified ? { classified: eventClassified } : {}),
      timestamp: time.timestamp,
    });
  }
  if (listsNewestFirst(parsed.map(({ event }) => event)) === false) parsed.reverse();
  parsed.sort((left, right) => right.timestamp - left.timestamp);
  // A redirect or a delay notice keeps the stage the parcel had before it. On a later day than the courier's round it
  // says that round ended without a delivery: the parcel waits for the next one, which has its own scan.
  let before: ClassifiedStatus | undefined;
  let beforeDay = '';
  for (const entry of [...parsed].reverse()) {
    const day = entry.event.time?.slice(0, 10) ?? '';
    if (!entry.classified && keepsInpostStage(entry.code) && before) {
      const roundOver = before.stage === 'out_for_delivery' && day > beforeDay;
      entry.classified = roundOver ? { status: 'in_transit', stage: 'in_transit' } : before;
      Object.assign(entry.event, { stage: entry.classified.stage, stage_source: roundOver ? 'carrier_map' : 'none' });
    } else if (entry.classified) beforeDay = day;
    before = entry.classified ?? before;
  }
  // The logistics centre's receipt is the acceptance when only the parcel's creation comes before it: a sender
  // delivering to the centre itself has no posting or collection scan.
  const oldestFirst = [...parsed].reverse();
  const moved = oldestFirst.findIndex((entry) => entry.classified && entry.classified.stage !== 'registered');
  const firstMove = moved > 0 && oldestFirst.slice(0, moved).some((entry) => entry.classified?.stage === 'registered') ? oldestFirst[moved] : undefined;
  if (firstMove?.code === FIRST_RECEIPT) {
    firstMove.classified = { status: 'in_transit', stage: 'accepted' };
    firstMove.event.stage = 'accepted';
  }
  const current = (code === FIRST_RECEIPT && firstMove && parsed[0] === firstMove ? firstMove.classified : classifyInpostStatus(code))
    ?? (keepsInpostStage(code) ? parsed.find((entry) => entry.classified)?.classified : undefined);
  // Once InPost sends the parcel back (LMD.9014, RTS.1001), the centres it passes are on its way to the sender. Until
  // RTS.1001 says it left for its sender, a round or a wait gives it to its recipient after all, and so does a delivery
  // (EOL) at any time: the sender's receipt has its own code (RTS.1002).
  const now: CarrierEvent = { provider_code: code, ...(current ? { stage: current.stage } : {}),
    ...(startsInpostReturn(code) ? { return_state: 'under_way' as const } : {}) };
  const back = readAnnouncedReturn([now, ...parsed.map(({ event }) => event)], {
    starts: (event) => event.return_state === 'under_way',
    shows: (event) => Boolean(event.provider_code?.startsWith('RTS.')),
    toRecipient: (event) => event.stage === 'delivered',
  });
  if (current && back) return { parsed, current: { status: 'exception', stage: now.stage as Stage } };
  return { parsed, ...(current ? { current } : {}) };
}

export function parseInpostTrackingResponse(payload: unknown, trackingNumber: string): CarrierResult {
  return parseInpostHubReply(payload, normalizeInpostTrackingNumber(trackingNumber), true);
}

// Failed visits whose title does not say why; the sentence under it does: the recipient was out, or refused the parcel.
const REASONED = new Set(['LMD.9004', 'LMD.9006', 'LMD.9017']);

/** The hub's fixed wording of a status, with the reason of a failed visit after it when `reasons` asks for it. */
function hubWording(row: Record<string, unknown>, reasons: boolean): string {
  const title = clean(row.statusTitle, 500);
  const reason = reasons && REASONED.has(statusCode(row.status)) ? clean(row.statusDescription, 500).replace(/\.$/, '') : '';
  return title && reason && reason !== title ? `${title}: ${reason}` : title;
}

/**
 * The hub's reply to an identifier asked as it is, such as the first twelve digits of a Mondial
 * Relay label, which the hub also knows: the reply must echo that identifier. Mondial Relay's scans leave the
 * code out, so they are staged and matched to their stored rows by the title alone, without `reasons`.
 */
export function parseInpostHubReply(payload: unknown, requested: string, reasons = false): CarrierResult {
  if (!isRecord(payload)) throw new SchemaError('InPost', 'InPost returned an invalid tracking response');
  const returned = clean(payload.trackingNumber, 64).toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!returned) throw new SchemaError('InPost', 'InPost did not return a shipment identifier');
  if (returned !== requested) throw new SchemaError('InPost', 'InPost returned a different shipment');
  const code = statusCode(payload.status);
  const rawDetails = payload.trackingDetails;
  if (rawDetails !== undefined && !Array.isArray(rawDetails)) {
    throw new SchemaError('InPost', 'InPost returned invalid tracking history');
  }
  const { parsed, current } = stageInpostScans((Array.isArray(rawDetails) ? rawDetails : []).filter(isRecord).slice(0, 500)
    .map((rawEvent) => ({
      code: statusCode(rawEvent.status),
      wording: hubWording(rawEvent, reasons),
      time: rawEvent.datetime,
      // A place is a town or hub with its country, such as "Exampletown (PL)";
      // one with no town comes as "null (PL)".
      place: clean(rawEvent.place, 200),
    })), code);
  const events = parsed.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  // Of the destination only the country code is sent; the origin country feeds no field.
  const country = isRecord(payload.destination) ? payload.destination.countryCode : undefined;
  const destination = typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? { destination_country: country } : {};
  // The recipient as the hub names them. The phone is not kept.
  const receiverName = clean(payload.receiverName, 160);
  const receiverAddress = clean(payload.receiverAddress, 300);
  const recipient = {
    ...(receiverName ? { receiver_name: receiverName } : {}),
    ...(receiverAddress ? { receiver_address: receiverAddress } : {}),
  };
  if (!current) {
    return {
      status: 'unknown',
      last_status_text: clean(payload.statusTitle, 500) || clean(payload.statusDescription, 500) || code || 'Tracking information received',
      last_update: events[0]?.time ?? null,
      expected_delivery: null,
      ...destination,
      ...recipient,
      events,
    };
  }
  // A parcel in one of InPost UK's layouts that the hub knows only by its creation: InPost UK's own tracker, which the
  // providers relay, has the parcel on its way and received ("We have your parcel") days before the hub's first warehouse
  // scan, so the answer is partial and a fuller provider history may replace it.
  const ukCreationOnly = INPOST_UK_NUMBER.test(requested) && current.stage === 'registered'
    && parsed.every((entry) => entry.classified?.stage === 'registered');
  const delivery = current.status === 'delivered' ? events.find((event) => event.stage === 'delivered' && event.stage_source !== 'none') : undefined;
  // The name the hub gives for a delivery's signature; an image or a link is not one.
  const signature = clean(payload.signature, 121);
  const signedBy = current.status === 'delivered' && signature.length <= 120 && /\p{L}/u.test(signature)
    && !/^(?:data:|https?:)/i.test(signature) ? signature : '';
  const result: CarrierResult = {
    status: current.status,
    current_stage: current.stage,
    last_status_text: hubWording(payload, reasons) || clean(payload.statusDescription, 500) || code,
    last_update: events[0]?.time ?? null,
    expected_delivery: null,
    ...(delivery ? { delivered_at: delivery.time } : {}),
    ...destination,
    ...recipient,
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(ukCreationOnly ? { history_truncated: true } : {}),
    events,
  };
  return { ...result, ...inpostDeadline(result) };
}

/**
 * A parcel as InPost UK's own tracker shows it: its scans staged by their codes, the newest giving the current stage.
 * Its summary status is the page's badge and stages nothing.
 */
export function inpostUkResult(parcel: InpostUkParcel): CarrierResult {
  const { parsed } = stageInpostScans(parcel.scans, '');
  const newest = parsed[0];
  // On the way back, a move or a round is an exception, whatever its code says of a parcel still coming.
  const current: ClassifiedStatus | undefined = newest?.classified && newest.event.return_state === 'under_way'
    ? { status: 'exception', stage: newest.event.stage as Stage } : newest?.classified;
  const events = parsed.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  const text = parcel.statusTitle || parcel.statusDescription || events[0]?.description || 'Tracking information received';
  const destination = parcel.destinationCountry ? { destination_country: parcel.destinationCountry } : {};
  if (!current) return { status: 'unknown', last_status_text: text, last_update: events[0]?.time ?? null, expected_delivery: null, ...destination, events };
  const delivery = current.status === 'delivered' ? events.find((event) => event.stage === 'delivered' && event.stage_source !== 'none') : undefined;
  const result: CarrierResult = {
    status: current.status,
    current_stage: current.stage,
    last_status_text: text,
    last_update: events[0]?.time ?? null,
    expected_delivery: null,
    ...(delivery ? { delivered_at: delivery.time } : {}),
    ...destination,
    events,
  };
  return { ...result, ...inpostDeadline(result) };
}

/**
 * The hub knows a UK parcel by its creation alone: InPost UK's own tracker may hold the rest. The hub has answered and
 * hands the parcel to the group's unit in another country, which the next step asks, so the error carries
 * `other_country`, as DPD Germany's does for a parcel its group holds abroad: a consumer's health does not read the
 * hand-off as the hub failing.
 */
class InpostUkCreationOnlyError extends IndeterminateError {
  constructor(readonly result: CarrierResult) {
    super('InPost', 'InPost\'s hub knows the UK parcel by its creation alone', { reason: 'other_country' });
    this.name = 'InpostUkCreationOnlyError';
  }
}

/** The languages the hub words its scans in for a reader. */
type InpostLanguage = 'pl' | 'en';

export class InpostTracker {
  readonly timeoutMs: number;
  readonly fetcher: typeof fetch | undefined;
  private readonly userAgent: string;
  private readonly recorder: StepRecorder | undefined;
  private readonly trawl: TrawlClient | null;
  private readonly points = new PointDirectory(async ({ signal, timeoutMs }, url) => {
    const { response, bytes } = await fetchBounded(url, { signal, headers: { Accept: 'application/json', 'User-Agent': this.userAgent } },
      { provider: 'InPost points', timeoutMs, maxBytes: MAX_RESPONSE_BYTES, allowHttpStatuses: [404], fetcher: this.fetcher });
    return response.status === 404 ? null : parseInpostPoint(parseJsonBytes(bytes, 'InPost points'), decodeURIComponent(url.slice(url.lastIndexOf('/') + 1)));
  }, POINT_MS);

  constructor(options: { timeoutMs?: number; fetcher?: typeof fetch; userAgent?: string; recorder?: StepRecorder; trawl?: TrawlClient | null } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetcher = options.fetcher;
    this.userAgent = userAgentOf(options.userAgent);
    this.recorder = options.recorder;
    this.trawl = options.trawl ?? null;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('InPost timeout must be positive');
    }
  }

  async fetch(rawTrackingNumber: string, context: TrackingContext = {}, enrich = true, language: InpostLanguage = 'en'): Promise<CarrierResult> {
    const trackingNumber = normalizeInpostTrackingNumber(rawTrackingNumber);
    // The default budget covers the request, the pause and the one transient retry.
    // A UK parcel the hub knows by its creation alone, or not at all, is asked of InPost UK's own tracker through the
    // browser service; recognition stays on the hub.
    const uk = enrich && INPOST_UK_NUMBER.test(trackingNumber) && this.trawl !== null;
    // The default budget covers the request, the pause and the one transient retry, and InPost UK's page when it may be asked.
    const budget = lookupBudget(context, 2 * this.timeoutMs + TRANSIENT_RETRY_DELAY_MS
      + (uk ? INPOST_UK_BROWSER_MS + TRAWL_TRANSPORT_ALLOWANCE_MS : 0));
    const result = await runSteps<CarrierResult>({ carrier: 'inpost', budgetMs: budget.remainingMs(), signal: budget.signal, recorder: this.recorder }, [{
      id: 'direct',
      run: async ({ signal, remainingMs }) => {
        const result = await this.fetchHub(trackingNumber, { signal, budgetMs: remainingMs }, enrich, language);
        if (uk && result.history_truncated) throw new InpostUkCreationOnlyError(result);
        return result;
      },
    }, {
      id: 'shipx',
      // Recognition asks it too: a hub failing on the parcel itself proves nothing, and InPost's own feed can confirm it.
      enabled: /^\d{24}$/.test(trackingNumber),
      recovers: error => isHubTrackingFailure(error, trackingNumber),
      run: async ({ signal, remainingMs, previousError }) => {
        const { response, bytes } = await fetchBounded(`${PICKUP_ENDPOINT}/${trackingNumber}`, {
          signal, headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
        }, { provider: 'InPost ShipX', timeoutMs: Math.min(this.timeoutMs, remainingMs), maxBytes: MAX_RESPONSE_BYTES,
          allowHttpStatuses: [404], fetcher: this.fetcher });
        // ShipX's narrower coverage cannot turn a failed hub into a parcel negative.
        if (response.status === 404) throw previousError;
        const result = parseInpostShipxSummary(parseJsonBytes(bytes, 'InPost ShipX'), trackingNumber);
        if (!result) throw previousError;
        signal.throwIfAborted();
        return result;
      },
    }, {
      id: 'trawl',
      enabled: uk,
      recovers: (error) => error instanceof InpostUkCreationOnlyError || error instanceof NotFoundError,
      run: async ({ signal, remainingMs, previousError }) => {
        const hub = previousError instanceof InpostUkCreationOnlyError ? previousError.result : undefined;
        let parcel: InpostUkParcel | null;
        try {
          parcel = await fetchInpostUk({ trawl: this.trawl, fetcher: this.fetcher }, trackingNumber, signal, remainingMs);
        } catch (error) {
          signal.throwIfAborted();
          // When InPost UK's tracker cannot be read, the hub's creation stands, partial. The hub's not-found alone proves
          // nothing for a number in Yodel's layouts, so the tracker's failure is the answer.
          if (hub) return hub;
          throw error;
        }
        if (parcel === null) {
          if (hub) return hub;
          throw new NotFoundError('InPost UK');
        }
        const result = inpostUkResult(parcel);
        if (!hub || result.events?.some((event) => event.stage !== 'registered')) return result;
        // Scans that stop short of InPost having the parcel, such as its notices that the parcel is on its way to it,
        // are shown, still open to a provider's fuller history; a tracker that adds no scan leaves the hub's answer.
        return (result.events?.length ?? 0) > (hub.events?.length ?? 0) ? { ...result, history_truncated: true } : hub;
      },
    }]);
    if (enrich && INPOST_UK_NUMBER.test(trackingNumber) && awaitsInpostDelivery(result.current_stage)) {
      const day = await this.fetchUkExpectedDay(trackingNumber, budget);
      context.signal?.throwIfAborted();
      if (day) return { ...result, expected_delivery: day };
    }
    return result;
  }

  /** The day InPost UK expects a parcel by, which neither the hub nor its tracker gives. A failure leaves the answer without one. */
  private async fetchUkExpectedDay(trackingNumber: string, budget: { signal: AbortSignal; remainingMs(): number }): Promise<string | undefined> {
    const allowance = Math.min(2_000, budget.remainingMs() - 100);
    if (allowance < 500) return undefined;
    try {
      const { bytes } = await fetchBounded(INPOST_UK_SUMMARY, {
        method: 'POST', signal: budget.signal, body: inpostUkSummaryBody(trackingNumber),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': this.userAgent },
      }, { provider: 'InPost UK summary', timeoutMs: Math.floor(allowance), maxBytes: MAX_RESPONSE_BYTES, fetcher: this.fetcher });
      return parseInpostUkExpectedDay(parseJsonBytes(bytes, 'InPost UK summary'), trackingNumber);
    } catch { return undefined; }
  }

  private async fetchHub(trackingNumber: string, context: TrackingContext, enrich: boolean, language: InpostLanguage): Promise<CarrierResult> {
    const budget = lookupBudget(context, 2 * this.timeoutMs + TRANSIENT_RETRY_DELAY_MS);
    // The hub words every parcel in Polish, whatever its country or Accept-Language,
    // unless the query names a language: a Polish reader gets that, anyone else English.
    const url = `${TRACKING_ENDPOINT}/${encodeURIComponent(trackingNumber)}${language === 'pl' ? '' : '?language=en'}`;
    const { response, bytes } = await fetchBounded(url, {
      signal: budget.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': language === 'pl' ? 'pl-PL,pl;q=0.9' : 'en-US,en;q=0.9',
        'User-Agent': this.userAgent,
      },
    }, {
      provider: 'InPost tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      retryTransient: true,
      deadline: budget.deadline,
      allowHttpStatuses: [404],
      fetcher: this.fetcher,
    });
    if (response.status === 404) {
      let problem: unknown;
      try { problem = parseJsonBytes(bytes, 'InPost tracking'); } catch { /* An HTML error page proves no shipment outcome. */ }
      if (isNotFoundProblem(problem, trackingNumber)) throw new NotFoundError('InPost');
      throw new IndeterminateError('InPost', 'InPost returned an unrecognized not-found response');
    }
    const result = parseInpostTrackingResponse(parseJsonBytes(bytes, 'InPost tracking'), trackingNumber);
    const allowance = (): number => Math.floor(Math.min(POINT_MS, budget.deadline - performance.now() - 100));
    if (enrich && /^\d{24}$/.test(trackingNumber) && needsInpostPickup(result) && allowance() >= LEAST_POINT_MS) {
      try {
        const endpoint = result.destination_country === 'IT' ? ITALIAN_PICKUP_ENDPOINT : PICKUP_ENDPOINT;
        const { bytes: pointBytes } = await fetchBounded(`${endpoint}/${trackingNumber}`, {
          signal: budget.signal, headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
        }, { provider: 'InPost pickup', timeoutMs: allowance(), maxBytes: MAX_RESPONSE_BYTES, fetcher: this.fetcher });
        const details: unknown = parseJsonBytes(pointBytes, 'InPost pickup');
        const point = parseInpostPickup(details, trackingNumber, result);
        if (point) {
          result.pickup_point = point;
          placeInpostWait(details, result);
          const hours = result.current_stage === 'ready_for_pickup' ? await this.pointHours(details, result, allowance(), budget.signal) : null;
          if (hours) result.pickup_hours = hours;
        }
      } catch { /* ShipX absence or failure leaves the hub's verified history usable, and one of the list of points the point. */ }
    }
    context.signal?.throwIfAborted();
    return result;
  }

  /** When the point is open: a locker that never closes says so in ShipX's reply, any other has its week in the list of points. */
  private async pointHours(details: unknown, result: CarrierResult, timeoutMs: number, signal: AbortSignal): Promise<PickupHours | null> {
    const { name, week: always } = inpostTarget(details);
    const list = POINTS.get(result.destination_country ?? '');
    const week = always ?? (list && timeoutMs >= LEAST_POINT_MS ? await this.points.read({ timeoutMs, signal }, `${list}/${encodeURIComponent(name)}`) : null);
    return week ? pickupHours({ time_zone: countryTimeZone(result.destination_country), read_at: new Date().toISOString(), week }) : null;
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new InpostTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent, recorder: environment.recorder,
    trawl: environment.trawl });
  return {
    id: 'inpost',
    steps: ['direct', 'shipx', 'trawl'],
    recordsSteps: true,
    track: (input, context) => tracker.fetch(input.number, context, true, readerLanguage(input, ['pl']) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, false), () => accepted(() => normalizeInpostTrackingNumber(number))),
  };
};
