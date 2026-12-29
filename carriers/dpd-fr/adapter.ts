
import { load } from '../../core/transport/html.js';
import { accepted, readerLanguage, recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { hasGs1CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult, type CarrierStatus, type EventPoint } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { runSteps } from '../../core/runner/index.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { workingDayAfter } from '../../core/time/workingDays.js';
import { clean, decodeText, fetchBounded, type TrawlClient } from '../../core/transport/index.js';
import { challengeWhenBlocked } from '../../core/transport/trawl.js';
import { DPDTracker } from '../dpd/adapter.js';
import { PickupLocator } from '../la-poste/locator.js';
import { dpdFranceGroupState } from './group.js';
import { isDeliveryStatusCell } from './identity.js';
import { DPD_FRANCE_LANGUAGES, dpdFranceWorded, dpdFranceWording } from './language.js';
import { classifyStatus, comparableText, includesAny, isAvailabilityNotice, isPutOffByAWorkingDay, isRebooking, isRecipientNotice, isScheduleNotice, isSentBack, isSentOn, isTriedAgainNextWorkingDay, startsReturn, statusMap } from './status.js';

// Protocol provenance:
// - DPD France publishes a server-rendered recipient page rather than a
//   reusable JSON feed, so the timeline is read out of `#tableTrace`: one row
//   per scan, four cells (date, clock, wording, operational location), plus a
//   details block per leg (`#infos1` outbound, `#infos2` return).
// - One page can describe two parcels: an outbound number and its return
//   number. The requested number decides which leg is read; the other leg's
//   rows never enter the result.
// - Cloudflare challenges every anonymous direct request, so the page is
//   fetched through the private browser service's native scrape API when one
//   is configured, and directly only without one.
// - DPD's group guest service holds DPD France's fourteen-digit numbers behind no
//   challenge, each milestone once and without a place: it gives the parcel's state
//   while the page does not answer.
const TRACKING_BASE = 'https://trace.dpd.fr/fr/trace';
const TIMEZONE = 'Europe/Paris';
/** DPD France's own numbers, which browser recognition reads on the trace page (its catalog `browserRecognition` pattern). */
const OWN_LAYOUTS = /^(?:10\d{12}|250\d{13})$/;
/** The ex-Exapaq depots' fourteen digits, which DPD's group service holds too. */
const DEPOT_NUMBERS = /^10\d{12}$/;
/** The numbers DPD's group service reads: fourteen digits, a depot of any unit first. */
const GROUP_NUMBERS = /^[01]\d{13}$/;
/**
 * DPD France as DPD's group guest service names its country and, as `shipmentBUCode`, the business
 * unit that sent a parcel: Germany's own parcels carry `001`, the Netherlands' `010`, Belgium's
 * `034` and DPD France's `038`.
 */
export const DPD_FRANCE_UNIT = { country: 'FR', name: 'DPD France', carrier: 'dpd-fr', zone: TIMEZONE, sender: '038' };
const DEFAULT_TIMEOUT_MS = 90_000;
const DIRECT_TIMEOUT_MS = 20_000;
/** Left to DPD's group service when the browser service does not get the page. */
const GROUP_RESERVE_MS = 12_000;
/**
 * The browser service's time after a refusal: a page whose check has to be solved, twice at times, comes within fifteen
 * seconds, and a refusal lasts as long as the time given.
 */
const REFUSED_TIMEOUT_MS = 25_000;
/** The browser service keeps its own transport allowance on top of this budget. */
const SOLVER_ALLOWANCE_MS = 15_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;
// A Pickup point's row ends its place with a link to the relay's details, which is no place.
const DETAILS_LINK = /\s*voir les d[ée]tails\s*[>›]?$/i;

/** Cloudflare interrupted the trace page with an interactive challenge. */
export class DPDFranceChallengeError extends ChallengeError {
  constructor(message = 'DPD France returned a Cloudflare browser challenge') {
    super('DPD France', message);
    this.name = 'DPDFranceChallengeError';
  }
}

/** DPD France positively reports that it does not know the parcel number. */
export class DPDFranceTrackingError extends NotFoundError {
  constructor() {
    super('DPD France', 'DPD France could not locate the shipment');
    this.name = 'DPDFranceTrackingError';
  }
}

/** A request's own timeout, shortened to what the lookup budget has left. */
function capped(timeoutMs: number, remainingMs: number): number {
  return Math.min(timeoutMs, Math.max(1, Math.floor(remainingMs)));
}

function challenged(status: number, headers: Headers, html: string): boolean {
  return (status === 403 && headers.get('cf-mitigated') === 'challenge')
    || /Just a moment|Performing security verification|Enable JavaScript and cookies/i.test(html);
}

/** Trace rows carry naive Paris wall-clock times in two separate cells. */
function parsedEventTime(date: string, clock: string): { iso: string; timestamp: number } | null {
  return zonedTime(`${date} ${clock}`, 'dd/MM/yyyy HH:mm', TIMEZONE);
}

/** "1.2 Kg" in the details block; absent, zero and implausible values are dropped. */
function weightKg(value: string): number | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*kg$/i.exec(clean(value, 32));
  const weight = match ? Number(match[1]!.replace(',', '.')) : Number.NaN;
  return Number.isFinite(weight) && weight > 0 && weight < 10_000 ? weight : null;
}

/** The details block prints a plain calendar day; only the day is retained. */
function expectedDeliveryDate(value: string): string | null {
  const parsed = zonedTime(value, 'dd/MM/yyyy', TIMEZONE, { maxLength: 32 });
  return parsed ? parsed.iso.slice(0, 10) : null;
}

/**
 * The day a row names: the recipient's booking ("… a programmé une nouvelle livraison à son adresse pour le
 * 09.03.2026") or the notice of the planned day ("La livraison de votre colis est programmée au 09.03.2026").
 */
function bookedDeliveryDate(description: string): string | null {
  const value = comparableText(description);
  const match = isRebooking(value) ? / pour le (\d{2}) (\d{2}) (\d{4})$/.exec(value)
    : isScheduleNotice(value) ? / programmee (?:au|le|pour le) (\d{2}) (\d{2}) (\d{4})$/.exec(value) : null;
  return match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
}

/**
 * Labels print a `250` parcel number with a GS1 check digit as a sixteenth
 * digit. The trace page takes that form and shows the fifteen-digit number, so
 * it is looked up by those fifteen digits; a wrong check digit is a typo.
 * DPD prints its fourteen-digit parcel numbers with a check character after
 * them, a letter for most: a matching letter is dropped, and a wrong one is a
 * typo. Fifteen digits stay as typed, since DPD France has fifteen-digit numbers
 * of its own and the trace page takes the check digit too.
 * DPD France also tracks eighteen-digit numbers beginning `1660`.
 */
export function normalizeDPDFranceTrackingNumber(raw: string): string {
  const value = raw.replace(/[\s.-]/g, '').toUpperCase();
  if (/^250\d{13}$/.test(value) && hasGs1CheckDigit(value)) return value.slice(0, 15);
  const parcel = /^[01]\d{13}[A-Z]$/.test(value) ? dpdParcelNumber(value) : null;
  if (parcel) return parcel;
  if (!/^(?:[01]\d{11,14}|250\d{9,12}|1660\d{14})$/.test(value)) {
    throw new InvalidInputError('DPD France', 'DPD France tracking numbers must start with 0, 1, or 250 and contain 12 to 15 digits, or start with 1660 and contain 18; a fourteen-digit number may end with its check character');
  }
  return value;
}

export function dpdFranceTrackingUrl(raw: string): string {
  const number = normalizeDPDFranceTrackingNumber(raw);
  return `${TRACKING_BASE}/${encodeURIComponent(number)}`;
}

/**
 * The Pickup point the "Voir les détails >" link of its rows opens, from the page's relay tab: its name before its id
 * ("NAME - P12345"), then its street, town and postcode on lines of their own. Given as the name, the street and
 * "postcode town".
 */
function pickupPoint($: ReturnType<typeof load>): string | undefined {
  const block = $('#relais p.card-text').first();
  const name = clean(block.children('strong').first().text(), 120);
  const rest = (block.html() ?? '').split(/<br\s*\/?>/i).slice(1).map((part) => clean(load(part).text(), 200)).filter(Boolean);
  if (!name || rest.length === 0) return undefined;
  const postcode = rest.findIndex((line) => /^\d{5}$/.test(line));
  if (postcode > 0) rest.splice(postcode - 1, 2, `${rest[postcode]} ${rest[postcode - 1]}`);
  return [name, ...rest].join('\n');
}

/**
 * The delivering depot's number and map marker, from the page's depot tab
 * ("DPD France SAS Etablissement 067"). Scan rows name depots by the same
 * number: "Agence DPD de Strasbourg (67)".
 */
function deliveringDepot($: ReturnType<typeof load>): { number: number; point: EventPoint } | null {
  const depot = $('#agence');
  // Only the first line, which names the depot: <br> carries no text, so .text() would join it to the street.
  const heading = (depot.find('.agInfos').first().html() ?? '').split(/<br\s*\/?>/i)[0]!;
  const number = /\bEtablissement\s+(\d{1,4})\s*$/i.exec(clean(load(heading).text(), 200))?.[1];
  const marker = depot.find('.marker-default').first();
  const point = eventPoint(marker.attr('data-lat'), marker.attr('data-lng'));
  // Mainland France and Corsica: DPD France's depots.
  if (!number || !point || point.latitude < 41 || point.latitude > 51.5 || point.longitude < -5.5 || point.longitude > 10) {
    return null;
  }
  return { number: Number(number), point };
}

/**
 * The delivering depot's name, street and town from the page's depot tab, a line each, where a
 * parcel "disponible au retrait dans votre agence DPD" waits.
 */
function depotCounter($: ReturnType<typeof load>): string | undefined {
  const lines = ($('#agence .agInfos').find('p').first().html() ?? '').split(/<br\s*\/?>/i)
    .map((part) => clean(load(part).text(), 200)).filter(Boolean);
  return lines.length > 1 && lines.some((line) => /^\d{5} \p{L}/u.test(line)) ? lines.join('\n') : undefined;
}

/** A number the page shows, in the form the trace page takes: a `250` label's fifteen digits without its check digit. */
function shownNumber(digits: string): string {
  return /^250\d{13}$/.test(digits) && hasGs1CheckDigit(digits) ? digits.slice(0, 15) : digits;
}

/** The number of the depot a scan names, "Agence DPD de La Crau (283)". */
function depotOf(location: string | undefined): string | undefined {
  return /\((\d{1,5})\)$/.exec(location ?? '')?.[1];
}

/**
 * How many of the newest rows, given newest first, are the way back to the sender: those after "Votre colis sera
 * retourné à l'expéditeur" that nobody took back since, once the parcel is scanned at another depot than the one that
 * returns it. DPD can still deliver from its own depot a parcel it meant to return, so the notice alone turns nothing.
 */
function wayBack(rows: ReadonlyArray<{ event: CarrierEvent; timestamp: number }>): number {
  const sentOn = rows.find(({ event }) => isSentOn(comparableText(event.description ?? '')))?.timestamp ?? -Infinity;
  const start = rows.reduce((oldest, { event, timestamp }, index) => (
    timestamp > sentOn && isSentBack(comparableText(event.description ?? '')) ? index : oldest), 0);
  const depot = depotOf(rows[start]?.event.location);
  return depot && rows.slice(0, start).some(({ event }) => ![undefined, depot].includes(depotOf(event.location))) ? start : 0;
}

/**
 * The trace page for one number. Another DPD unit's number for a parcel DPD France delivers is
 * answered under DPD France's own: the page binds the requested number to its outbound tab
 * (`#btnOngletAller[data-colis]`) and shows the parcel's `250` number. With `aliases`, that one
 * parcel answers and names its number as `canonical_tracking_number`; recognition, which claims the
 * number, does not take it.
 */
export function parseDPDFranceTrackingHtml(html: string, rawTrackingNumber: string, { aliases = false } = {}): CarrierResult {
  const trackingNumber = normalizeDPDFranceTrackingNumber(rawTrackingNumber);
  if (!html.trim()) throw new SchemaError('DPD France', 'DPD France returned an empty tracking response');
  if (/Just a moment|Performing security verification|Enable JavaScript and cookies/i.test(html)) {
    throw new DPDFranceChallengeError();
  }

  const $ = load(html);
  const displayedNumbers = (selector: string) => $(selector).map((_, element) => (
    shownNumber(clean($(element).text(), 64).replace(/\D/g, ''))
  )).get().filter(Boolean);
  const detailsNumbers = (selector: string) => $(`${selector} .tableInfosAR`).map((_, element) => {
    const row = $(element);
    return comparableText(row.find('strong').text()) === 'n colis'
      ? shownNumber(clean(row.find('.tdInfos').text(), 64).replace(/\D/g, ''))
      : '';
  }).get().filter(Boolean);
  const outboundNumbers = [
    ...displayedNumbers('.parcelNumberAller'),
    ...detailsNumbers('#infos1'),
  ];
  const returnNumbers = [
    ...displayedNumbers('.parcelNumberRetour'),
    ...detailsNumbers('#infos2'),
  ];
  const responseNumbers = [...new Set([...outboundNumbers, ...returnNumbers])];

  if (responseNumbers.length === 0) {
    if (/pas en mesure de retrouver le num[eé]ro de colis|num[eé]ro de colis inconnu/i.test(html)) {
      throw new DPDFranceTrackingError();
    }
    throw new SchemaError('DPD France', 'DPD France did not return tracking details');
  }
  const outbound = [...new Set(outboundNumbers)];
  const alias = aliases && !responseNumbers.includes(trackingNumber) && outbound.length === 1
    && clean($('#btnOngletAller').attr('data-colis') ?? '', 64).replace(/\D/g, '') === trackingNumber ? outbound[0] : undefined;
  if (!responseNumbers.includes(trackingNumber) && !alias) {
    throw new SchemaError('DPD France', 'DPD France returned a different shipment');
  }
  const isReturn = !outboundNumbers.includes(trackingNumber) && returnNumbers.includes(trackingNumber);
  const eventSelector = isReturn
    ? '#tableTrace tr.tabTraceColisRetour'
    : '#tableTrace tr.tabTraceColisAller';
  const detailsSelector = isReturn ? '#infos2' : '#infos1';

  const depot = deliveringDepot($);
  const parsedEvents: Array<{
    event: CarrierEvent;
    status: CarrierStatus;
    timestamp: number;
    sourceIndex: number;
  }> = [];
  const seen = new Set<string>();
  $(eventSelector).slice(0, MAX_EVENTS_TO_INSPECT).each((sourceIndex, element) => {
    const row = $(element);
    const cells = row.children('td');
    const date = clean(cells.eq(0).text(), 32);
    const clock = clean(cells.eq(1).text(), 32);
    const description = dpdFranceWording(clean(cells.eq(2).text()));
    const cell = clean(cells.eq(3).text()).replace(DETAILS_LINK, '');
    // The delivered row's cell repeats the delivery, which is no place.
    const location = isDeliveryStatusCell(cell) ? '' : cell;
    const time = parsedEventTime(date, clock);
    if (!time || !description) return;
    const identity = JSON.stringify([time.iso, location, description]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = classifyStatus(description);
    // Wording the map does not recognize carries no stage: the sync's
    // classifier decides, and the row still stays visible in the history.
    const mapped = classified.status !== 'unknown';
    const depotNumber = depotOf(location);
    const point = depot && depotNumber && Number(depotNumber) === depot.number ? depot.point : null;
    parsedEvents.push({
      event: {
        time: time.iso,
        location,
        description,
        ...(mapped ? { stage: classified.stage } : {}),
        ...(point ? { point } : {}),
      },
      status: classified.status,
      timestamp: time.timestamp,
      sourceIndex,
    });
  });
  parsedEvents.sort((left, right) => (
    right.timestamp - left.timestamp || left.sourceIndex - right.sourceIndex
  ));
  // In one minute the wait at the Pickup point comes before the collection that ends it, whichever DPD lists first.
  parsedEvents.forEach((row, index) => {
    let above = index;
    while (row.event.stage === 'delivered' && parsedEvents[above - 1]?.timestamp === row.timestamp
      && parsedEvents[above - 1]!.event.stage === 'ready_for_pickup') above -= 1;
    if (above < index) parsedEvents.splice(above, 0, ...parsedEvents.splice(index, 1));
  });
  // Oldest first: the notices to the recipient keep the stage of the scan before them, so they cannot
  // pull the parcel back. A return starts, and is given up when the parcel is sent on to a recipient after all.
  let previous: Stage | undefined;
  let returning = false;
  for (const row of [...parsedEvents].reverse()) {
    const { event } = row;
    const text = comparableText(event.description ?? '');
    if (isRecipientNotice(text)) Object.assign(event, { stage: previous ?? 'registered', stage_source: 'none' });
    // Told of the wait after the collection that ended it: the notice says nothing new, unless a second wait came between.
    else if (previous === 'delivered' && isAvailabilityNotice(text)) {
      Object.assign(event, { stage: previous, stage_source: 'none' });
      row.status = 'unknown';
    }
    else if (event.stage) previous = event.stage as Stage;
    if (startsReturn(text)) Object.assign(event, { return_state: 'under_way' });
    else if (returning && isSentOn(text)) Object.assign(event, { return_state: 'called_off' });
    returning = startsReturn(text) || (returning && !isSentOn(text));
  }
  for (const row of parsedEvents.slice(0, wayBack(parsedEvents))) {
    if (!row.event.stage) continue;
    const back = onReturnLeg(row.event.stage as Stage);
    const moved = back.stage !== row.event.stage;
    Object.assign(row.event, back);
    if (moved && row.status !== 'unknown') row.status = 'exception';
  }
  const events = parsedEvents.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  const latest = parsedEvents.find((event) => event.status !== 'unknown');
  const status = latest?.status ?? 'unknown';
  const lastStatusText = events[0]?.description ?? 'Tracking information received';
  // A staged newest row leads, a notice to the recipient with the stage it kept included: the result status alone
  // says out for delivery for a parcel waiting in a Pickup point. Below a newest row the map does not know, the newest
  // staged row does, as for the status: the status alone reads a refusal or a hold, an exception, as a failed attempt.
  const currentStage = leadingScan(events, statusMap)?.stage;

  const details = $(`${detailsSelector} .tableInfosAR`).toArray().map((element) => {
    const row = $(element);
    return { label: comparableText(row.find('strong').text()), value: row.find('.tdInfos').text() };
  });
  const detailsDay = details
    .filter(({ label }) => includesAny(label, ['livraison prevue', 'date de livraison prevue']))
    .map(({ value }) => expectedDeliveryDate(value))
    .find(Boolean) ?? null;
  // A booking or a planned day newer than every other recognized row names the day, over the details block's.
  // A delivery put off by a working day as the newest one, which DPD posts on the day it planned, and a round that says
  // the next one comes the next working day move to the next weekday, unless the recipient's newest booking or the
  // details block names a later day.
  const latestWording = comparableText(latest?.event.description ?? '');
  const triedAgain = isTriedAgainNextWorkingDay(latestWording);
  const putOffOn = latest && (triedAgain || isPutOffByAWorkingDay(latestWording))
    ? /^\d{4}-\d{2}-\d{2}/.exec(latest.event.time ?? '')?.[0] : undefined;
  const planned = putOffOn ? parsedEvents.map(({ event }) => bookedDeliveryDate(event.description ?? '')).find(Boolean) ?? detailsDay : null;
  const expectedDelivery = putOffOn ? [workingDayAfter(putOffOn, 'FR'), planned].filter((day): day is string => !!day).sort().at(-1)!
    : parsedEvents.slice(0, latest ? parsedEvents.indexOf(latest) + 1 : undefined)
      .map(({ event }) => bookedDeliveryDate(event.description ?? '')).find(Boolean) ?? detailsDay;
  const weight = details
    .filter(({ label }) => label.startsWith('poids'))
    .map(({ value }) => weightKg(value))
    .find((value) => value !== null) ?? null;
  const deliveredAt = status === 'delivered'
    ? events.find((event) => event.stage === 'delivered' && event.stage_source !== 'none')?.time
    : undefined;
  // The relay tab goes on naming the point after the parcel left it, for another round, for the depot's counter or back
  // to its sender.
  const wait = events.findIndex((event) => event.stage === 'ready_for_pickup');
  const atDepot = /agence/i.test(events[wait]?.description ?? '');
  const left = events.slice(0, Math.max(0, wait)).some((event) => event.return_state === 'under_way'
    || ['in_transit', 'out_for_delivery', 'returned'].includes(event.stage ?? ''));
  const relay = isReturn || left ? undefined
    : atDepot ? (currentStage === 'ready_for_pickup' ? depotCounter($) : undefined) : pickupPoint($);

  return {
    status,
    ...(currentStage ? { current_stage: currentStage } : {}),
    last_status_text: lastStatusText,
    last_update: events[0]?.time ?? null,
    expected_delivery: status === 'delivered' || (status === 'exception' && !triedAgain) ? null : expectedDelivery,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(relay ? { pickup_point: relay } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    timezone: TIMEZONE,
    ...(alias ? { canonical_tracking_number: alias } : {}),
    events,
  };
}

export interface DPDFranceTrackerOptions {
  timeoutMs?: number;
  directTimeoutMs?: number;
  /** Whole-lookup budget; defaults to both tiers plus the solver's own allowance. */
  budgetMs?: number;
  fetcher?: typeof fetch;
  trawl?: TrawlClient | null;
  recorder?: StepRecorder;
  /** DPD's group guest service, asked about a fourteen-digit number when the page does not answer. */
  group?: DPDFranceGroupLookup;
}

/** A lookup of a DPD parcel number in DPD's group-wide guest service. */
export type DPDFranceGroupLookup = (number: string, context: TrackingContext) => Promise<CarrierResult>;

export class DPDFranceTracker {
  readonly timeoutMs: number;
  readonly directTimeoutMs: number;
  readonly budgetMs: number;
  private readonly fetcher?: typeof fetch;
  private readonly trawl: TrawlClient | null;
  private readonly recorder?: StepRecorder;
  private readonly group?: DPDFranceGroupLookup;

  constructor(options: DPDFranceTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.directTimeoutMs = Math.max(1_000, Math.min(
      this.timeoutMs,
      options.directTimeoutMs ?? DIRECT_TIMEOUT_MS,
    ));
    this.budgetMs = options.budgetMs
      ?? this.directTimeoutMs + this.timeoutMs + SOLVER_ALLOWANCE_MS;
    this.fetcher = options.fetcher;
    this.trawl = options.trawl ?? null;
    this.recorder = options.recorder;
    this.group = options.group;
  }

  /**
   * `aliases` takes another DPD unit's number for the parcel; recognition, which claims the number, does not.
   * `english` gives the group service's stand-in in DPD's own labels rather than in the page's French.
   */
  async fetch(rawTrackingNumber: string, context: TrackingContext = {}, { aliases = false, english = false } = {}): Promise<CarrierResult> {
    const number = normalizeDPDFranceTrackingNumber(rawTrackingNumber);
    const url = dpdFranceTrackingUrl(number);
    const trawl = this.trawl;
    const direct = async (timeoutMs: number, signal: AbortSignal): Promise<string> => {
      try {
        return await this.directGet(url, capped(this.directTimeoutMs, timeoutMs), signal);
      } catch (error) {
        // The GET runs only without a browser service, so the challenge has
        // to carry the operator's next step itself.
        if (!(error instanceof DPDFranceChallengeError)) throw error;
        throw new DPDFranceChallengeError(
          'DPD France requires a browser challenge solver; configure FLARESOLVERR_URL',
        );
      }
    };
    const page = (html: string): CarrierResult => ({
      ...parseDPDFranceTrackingHtml(html, number, { aliases }), tracking_url: url, tracking_source: 'rendered-page',
    });
    const group = GROUP_NUMBERS.test(number) ? this.group : undefined;
    const rest = new PageRest('dpd-fr', trawl);
    return runSteps<CarrierResult>({
      carrier: 'dpd-fr', budgetMs: context.budgetMs ?? this.budgetMs, signal: context.signal, recorder: this.recorder,
    }, [
      // Cloudflare challenges every plain GET, so a browser service, when
      // there is one, is asked at once. Without one, a GET that fails to
      // reach DPD, or hangs, is sent once more: the first gets at most half
      // of what is left, so the second fits in the rest.
      { id: 'direct', enabled: trawl === null, run: async ({ remainingMs, signal }) => page(await direct(firstAttemptMs(remainingMs), signal)) },
      { ...networkRetryStep(async ({ remainingMs, signal }) => page(await direct(remainingMs, signal))), enabled: trawl === null },
      {
        id: 'trawl',
        enabled: trawl !== null,
        run: ({ remainingMs, signal }) => rest.read('DPD France', async () => {
          // The group service, when it can stand in, keeps its time, half of a short budget at most.
          const timeoutMs = capped(rest.refusing ? Math.min(REFUSED_TIMEOUT_MS, this.timeoutMs) : this.timeoutMs, group ? Math.max(remainingMs - GROUP_RESERVE_MS, remainingMs / 2) : remainingMs);
          return page((await trawl!.scrape({
            url,
            skipHttp: true,
            maxTier: 3,
            maxTimeout: timeoutMs,
          }, {
            provider: 'TRAWL while fetching DPD France',
            timeoutMs,
            maxBytes: MAX_RESPONSE_BYTES,
            fetcher: this.fetcher,
            signal,
          }).catch(challengeWhenBlocked('DPD France', 'DPD France refused the browser service at its Cloudflare check'))).html);
        }),
      },
      {
        id: 'group',
        enabled: group !== undefined,
        // A parcel the group does not hold, or its own failure, leaves the page's: the page can hold the parcel.
        run: async ({ remainingMs, signal, previousError }) => {
          const answer = await group!(number, { signal, budgetMs: remainingMs }).catch(() => {
            context.signal?.throwIfAborted();
            return null;
          });
          if (!answer) throw previousError;
          return { ...dpdFranceGroupState(answer, english), timezone: TIMEZONE, tracking_url: url, tracking_source: 'structured-web-response' };
        },
      },
    ]);
  }

  private async directGet(url: string, timeoutMs: number, signal: AbortSignal): Promise<string> {
    const result = await fetchBounded(url, {
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36',
      },
    }, {
      provider: 'DPD France tracking',
      timeoutMs,
      maxBytes: MAX_RESPONSE_BYTES,
      redirect: 'follow',
      allowHttpError: true,
      fetcher: this.fetcher,
    });
    const html = decodeText(result.bytes);
    if (challenged(result.response.status, result.response.headers, html)) {
      throw new DPDFranceChallengeError();
    }
    if (!result.response.ok) {
      throw new IndeterminateError('DPD France', `DPD France tracking returned HTTP ${result.response.status}`);
    }
    return html;
  }
}

export const adapter: AdapterFactory = (environment) => {
  // DPD's guest service answers for the whole group; Belgium's unit asks it alone.
  const group = new DPDTracker({ country: 'BE', fetcher: environment.fetcher, userAgent: environment.userAgent });
  const options = { fetcher: environment.fetcher, trawl: environment.trawl, recorder: environment.recorder };
  const tracker = new DPDFranceTracker({ ...options, group: (number, context) => group.guest(number, context) });
  // The Pickup network's points, whose hours La Poste's locator tells.
  const locator = new PickupLocator(environment.fetcher, environment.userAgent);
  // Only the page's own rows confirm a number.
  const pages = new DPDFranceTracker(options);
  return {
    id: 'dpd-fr',
    // The browser service's native scrape API, or a direct HTML GET without one, then DPD's group service.
    steps: ['direct', 'retry', 'trawl', 'group'],
    // Read on the French page, which the map reads; each row is worded for an English reader from DPD France's own sentences (`dpdFranceWorded`).
    track: async (input, context = {}) => {
      const language = readerLanguage(input, DPD_FRANCE_LANGUAGES);
      const deadline = performance.now() + (context.budgetMs ?? tracker.budgetMs);
      const result = await tracker.fetch(input.number, context, { aliases: true, english: language === 'en' });
      return dpdFranceWorded(await locator.withHours(result, { leftMs: deadline - performance.now(), signal: context.signal }), language);
    },
    // DPD's group service, which no challenge guards, names DPD France as the unit that sent a
    // parcel, or places another unit's parcel at a French delivery depot. It holds the ex-Exapaq
    // depots' numbers, but a miss there leaves them to the trace page; the sixteen-digit labels are
    // left to browser recognition.
    recognize: async (number, context) => {
      if (!accepted(() => normalizeDPDFranceTrackingNumber(number))) return { known: false };
      const normalized = normalizeDPDFranceTrackingNumber(number);
      if (OWN_LAYOUTS.test(normalized) && !DEPOT_NUMBERS.test(normalized)) {
        throw new IndeterminateError('DPD France', 'Only the trace page settles DPD France\'s own numbers');
      }
      return { known: await group.deliversIn(number, DPD_FRANCE_UNIT, context, DEPOT_NUMBERS.test(normalized)) };
    },
    // Cloudflare challenges every plain GET, so only the browser phase can ask DPD France. The trace page
    // shows only the requested parcel, on Paris time: its dated rows confirm the number.
    recognizeWithBrowser: (number, context) => (accepted(() => normalizeDPDFranceTrackingNumber(number))
      ? recognizeFromBrowserLookup(() => pages.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null })),
  };
};
