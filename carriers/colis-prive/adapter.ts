/**
 * Colis Privé: the public "Mon Colis" detail page.
 *
 * One bounded GET per lookup ('direct' step). The page is server-rendered HTML
 * that contains the status banner, the timeline table and — in a `.divDesti`
 * block — the recipient's name and full delivery address. That block becomes the
 * result's recipient and is then removed, so no other selector reads it.
 *
 * The lookup credential is the 12-character shipment number followed by the
 * recipient's postcode: five digits in France, four in Belgium, bare or after
 * B, or L and four digits in Luxembourg. The postcode comes at the end of the
 * number, as in Colis Privé's own links, or as a separate input. It is what
 * makes the page reachable, so it is part of the tracking credential: it is
 * never logged, put in an issue or written into a fixture.
 */

import { load } from '../../core/transport/html.js';
import { lookupBudget, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { colisPrivePostcode, isColisPriveCredential } from '../../core/catalog/postcode.js';
import { InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { broughtToAddress } from '../../core/status/deliveredTo.js';
import type { Stage } from '../../core/status/index.js';
import { UpstreamHttpError, clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { locatePlace } from '../../places/index.js';
import { classifyStatus, comparableText } from './status.js';

export { classifyStatus } from './status.js';

const PROVIDER = 'Colis Privé';
const TRACKING_ENDPOINT = 'https://www.colisprive.com/moncolis/pages/DetailColis.aspx';
const TIMEZONE = 'Europe/Paris';
const MAX_RESPONSE_BYTES = 500_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_EVENTS_TO_RETURN = 100;
const CREDENTIAL_MESSAGE = 'Colis Privé tracking requires the 12-character shipment number and the recipient postcode '
  + '(5 digits in France, 4 in Belgium, or L and 4 digits in Luxembourg)';
const SHIPMENT = /^[A-Z0-9]{12}$/;

/** The shipment with its postcode at the end, as Colis Privé's links carry it. */
function shipmentPart(credential: string): string {
  return credential.slice(0, 12);
}

function displayedShipmentNumber(value: string): string {
  return value.replace(/\s/g, '').toLocaleUpperCase('en-US');
}

/**
 * The timeline prints `DD/MM/YYYY` and no clock, so a scan keeps its day alone
 * in `local_time`. This helper gives the day's sort key, rejecting impossible
 * dates such as 31/02.
 */
function dateKey(value: string): number | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(paddedDate(value));
  if (!match) return null;
  const [, day, month, year] = match;
  const timestamp = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const date = new Date(timestamp);
  if (
    date.getUTCFullYear() !== Number(year)
    || date.getUTCMonth() !== Number(month) - 1
    || date.getUTCDate() !== Number(day)
  ) return null;
  return timestamp;
}

/**
 * Kept as a named class because the host's sync tests and the grouped live
 * suite construct it and match on its name. It is a plain `NotFoundError`.
 */
export class ColisPriveTrackingError extends NotFoundError {
  constructor() {
    super(PROVIDER);
    this.name = 'ColisPriveTrackingError';
  }
}

/**
 * The value the page is opened with: the shipment and the postcode, written
 * after it or given apart. A bare shipment is a missing credential, as the
 * page never opens without its postcode.
 */
export function normalizeColisPriveCredential(raw: string, rawPostcode = ''): string {
  const number = raw.trim().toLocaleUpperCase('en-US');
  if (rawPostcode.trim()) {
    const postcode = colisPrivePostcode(rawPostcode);
    if (!SHIPMENT.test(number) || !postcode) throw new InvalidInputError(PROVIDER, CREDENTIAL_MESSAGE);
    return `${number}${postcode}`;
  }
  if (SHIPMENT.test(number)) throw new InputRequiredError(PROVIDER, 'the recipient postcode', CREDENTIAL_MESSAGE);
  if (!isColisPriveCredential(number)) throw new InvalidInputError(PROVIDER, CREDENTIAL_MESSAGE);
  return number;
}

/** The day a row announces for a confirmed appointment or a relay drop-off: "… le DD/MM/YYYY". */
function plannedDay(description: string): string | null {
  if (!/\b(?:rendez vous est confirme|va etre prochainement depose)\b/.test(comparableText(description))) return null;
  const match = /\ble (\d{2})\/(\d{2})\/(\d{4})\.?$/.exec(paddedDate(description));
  return match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
}

/** The day the banner prints after "Date RDV", the next time the courier comes. */
function appointmentDay(text: string): string | null {
  const day = dateKey(clean(text, 32));
  return day === null ? null : new Date(day).toISOString().slice(0, 10);
}

/** What the page says beside "Définir une date de livraison" of a parcel it no longer reschedules because it went back. */
const SENT_BACK = /\bil a ete retourne a l expediteur\b/;

const SETTLED: ReadonlySet<string> = new Set(['delivered', 'returned', 'exception', 'failed_attempt', 'ready_for_pickup']);

/** The same page on another Colis Privé host that a redirect names, as the bare domain sends every request to www. */
function movedHost(response: Response, requested: string): string | null {
  if (response.status < 300 || response.status >= 400) return null;
  const location = response.headers.get('location');
  if (!location) return null;
  const from = new URL(requested);
  let to: URL;
  try {
    to = new URL(location, from);
  } catch {
    return null;
  }
  const ours = /(?:^|\.)colisprive\.com$/.test(to.hostname) && to.protocol === 'https:';
  return ours && to.hostname !== from.hostname && to.pathname === from.pathname && to.search === from.search ? to.toString() : null;
}

export function colisPriveTrackingUrl(rawCredential: string, rawPostcode = ''): string {
  const credential = normalizeColisPriveCredential(rawCredential, rawPostcode);
  const url = new URL(TRACKING_ENDPOINT);
  url.searchParams.set('numColis', credential);
  url.searchParams.set('lang', 'fr');
  return url.toString();
}

// A line that opens with a French, Belgian or Luxembourg postcode, as an address's town line does.
const TOWN_LINE = /^(?:\d{5}|[BL]?-?\d{4})\s/i;
// A street line has its house number, first in France ("12 BIS RUE"), last in Belgium ("RUE EXEMPLE 12"), or opens with
// its kind. A longer number is no house's: a sender can write its own behind the recipient's name.
const STREET_LINE = /(?<!\d)\d{1,4}(?!\d)|^(?:rue|avenue|av|boulevard|bd|chemin|route|allée|allee|impasse|place|quai|résidence|residence|hameau|lieu[ -]dit)\s/i;

/**
 * The recipient block's lines: the name, then the street and the postcode and town. The page
 * can leave the name out, so a block that opens with a street or a town line has none.
 * The address keeps its street lines on one.
 */
function recipientOf(block: string): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const lines = block.split('\n').map((line) => clean(line, 200)).filter(Boolean).slice(0, 6);
  if (!lines.length) return {};
  const named = !STREET_LINE.test(lines[0]!) && !TOWN_LINE.test(lines[0]!);
  const address = named ? lines.slice(1) : lines;
  const town = address.length > 1 && TOWN_LINE.test(address.at(-1)!) ? address.pop()! : '';
  const written = [address.join(', '), town].filter(Boolean).join('\n');
  return { ...(named ? { receiver_name: lines[0]! } : {}), ...(written ? { receiver_address: written } : {}) };
}

/**
 * The recipient's country, which the page never names, from the postcode it was opened with. Belgium and Luxembourg both
 * have four digits, so without a letter the town of the address tells which. A French overseas postcode gives none.
 */
function destinationOf(postcode: string, address: string | null | undefined): string | undefined {
  if (postcode === '98000') return 'MC';
  if (postcode.length === 5 && /^\d/.test(postcode)) return /^9[78]/.test(postcode) ? undefined : 'FR';
  if (postcode.startsWith('B')) return 'BE';
  if (postcode.startsWith('L')) return 'LU';
  const country = locatePlace(address?.split('\n').at(-1), { countries: ['BE', 'LU'] })?.country;
  return country === 'BE' || country === 'LU' ? country : undefined;
}

/** The sender the page's heading names: "Suivi de votre colis expédié par AMAZON". A lone dot and "B2C" name nobody. */
function senderOf(heading: string): string {
  const name = clean(/expédié par\s(.*)$/i.exec(clean(heading, 300))?.[1], 120);
  return /\p{L}/u.test(name) && !/^B2C$/i.test(name) ? name : '';
}

const TAKEN_IN = /est pris en charge par Colis Privé/i;
/** The steps to the delivery in Colis Privé's words, first to last. */
const STEPS = [/en cours de préparation par l'expéditeur/i, /arrivé chez le partenaire d'expédition/i, /en transit vers Colis Privé/i,
  TAKEN_IN, /arrivé (?:sur|dans) notre agence/i, /en cours de (?:distribution|livraison) par le livreur/i, /a été livré/i];
const stepOf = (event: CarrierEvent): number => STEPS.findIndex((step) => step.test(event.description ?? ''));

export function parseColisPriveTrackingHtml(
  html: string,
  rawCredential: string,
): CarrierResult {
  const credential = normalizeColisPriveCredential(rawCredential);
  if (!html.trim()) throw new SchemaError(PROVIDER, 'Colis Privé returned an empty tracking response');

  const $ = load(html);
  // This section holds the recipient's name, then their address, one line each. It is
  // read on its own and removed, so no other selector takes its text for a status.
  const block = $('.divDesti .tdText').first();
  block.find('br').replaceWith('\n');
  const recipient = recipientOf(block.text());
  $('.divDesti').remove();
  const destination = destinationOf(credential.slice(12), recipient.receiver_address);

  const banner = $('.BandeauInfoColis').first();
  if (banner.length === 0) {
    throw new SchemaError(PROVIDER, 'Colis Privé did not return tracking details');
  }

  const responseNumber = displayedShipmentNumber(banner.find('.divColis .tdText').first().text());
  if (!/^[A-Z0-9]{12}$/.test(responseNumber)) {
    throw new SchemaError(PROVIDER, 'Colis Privé returned an invalid shipment number');
  }
  if (responseNumber !== shipmentPart(credential)) {
    throw new SchemaError(PROVIDER, 'Colis Privé returned a different shipment');
  }

  const statusText = clean(banner.find('.divStatut .tdText').first().text());
  if (!statusText) throw new SchemaError(PROVIDER, 'Colis Privé did not return a shipment status');

  const parsedEvents: Array<{
    event: CarrierEvent;
    status: CarrierStatus;
    timestamp: number;
    index: number;
  }> = [];
  const seen = new Set<string>();
  $('.tableHistoriqueColis tr.bandeauText').each((index, element) => {
    const row = $(element);
    const description = clean(row.children('td[headers="th-statut"]').first().text());
    const timestamp = dateKey(clean(row.children('td[headers="th-date"]').first().text(), 32));
    if (timestamp === null || !description) return;
    const day = new Date(timestamp).toISOString().slice(0, 10);
    const identity = `${day}\0${description}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = classifyStatus(description);
    parsedEvents.push({
      event: {
        local_time: day,
        location: '',
        description,
        // Unmapped wording carries no stage: the sync classifies and records it.
        ...(classified.stage ? { stage: classified.stage } : {}),
      },
      status: classified.status,
      timestamp,
      index,
    });
  });
  const listedFirst = parsedEvents[0];
  parsedEvents.sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  // The page can list one day's rows in the order Colis Privé recorded them, the arrival at the regional agency ahead of
  // the parcel being taken in and sent to it. Rows of one day that are all steps on the way to the round go in its order.
  for (let from = 0; from < parsedEvents.length;) {
    let to = from + 1;
    while (parsedEvents[to]?.timestamp === parsedEvents[from]!.timestamp) to += 1;
    const day = parsedEvents.slice(from, to).map((row) => ({ row, step: stepOf(row.event) }));
    if (to - from > 1 && day.every(({ step }) => step >= 0) && new Set(day.map(({ step }) => step)).size === day.length) {
      parsedEvents.splice(from, to - from, ...day.sort((left, right) => right.step - left.step).map(({ row }) => row));
    }
    from = to;
  }
  // Colis Privé taking the parcel in again after it moved is a step on the way, not its first receipt.
  let moved = false;
  for (const { event } of [...parsedEvents].reverse()) {
    if (moved && event.stage === 'accepted') event.stage = 'in_transit';
    moved ||= event.stage !== undefined && !['registered', 'accepted'].includes(event.stage);
  }
  const events = parsedEvents.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);

  // The banner can lag the timeline: one that repeats an older row's wording
  // while the newest row says something else gives way to that row. A banner
  // the page's first row repeats stands: Colis Privé lists a scan it records
  // late, such as the delivery, above the rows already there, with its day.
  // Not so the parcel's intake, which it can record hours after the arrival
  // at the agency: the parcel stays at the later step.
  const [newest, ...older] = parsedEvents;
  const shown = comparableText(statusText);
  const says = (row: typeof newest, words: string): boolean => comparableText(row?.event.description ?? '') === words;
  const takenInLate = newest && TAKEN_IN.test(statusText) && stepOf(newest.event) > STEPS.indexOf(TAKEN_IN);
  const lagging = newest?.event.stage && !says(newest, shown) && (takenInLate || !says(listedFirst, shown))
    && older.some((row) => says(row, shown));
  const summary = lagging ? newest.event.description! : statusText;
  const read = classifyStatus(summary);
  // The intake reads as its row does: a first receipt, or a step on the way.
  const taken = read.stage === 'accepted' && parsedEvents.find((row) => says(row, comparableText(summary)))?.event.stage;
  const current = taken ? { ...read, stage: taken as Stage } : read;
  const status = current.status !== 'unknown'
    ? current.status
    : parsedEvents.find((event) => event.status !== 'unknown')?.status ?? 'unknown';
  // The newest announced day, unless the parcel has settled or the latest row is already past it.
  const stage = current.stage ?? parsedEvents.find(({ event }) => event.stage)?.event.stage;
  const planned = parsedEvents.map(({ event }) => plannedDay(event.description ?? '')).find(Boolean) ?? null;
  // The page keeps the relay's block once the parcel is collected, sent back or sent on to another relay. The parcel is on
  // its way there while the drop-off is the last thing announced, before or during the courier's round. Nothing shows
  // that the block follows a parcel to another relay, so once it was collected there it has none.
  const announced = parsedEvents.find(({ event }) => stepOf(event) < 0);
  const collected = stage === 'delivered' && !broughtToAddress(summary) && lastMovement(events) === 'ready_for_pickup'
    && !events.some(({ description }) => /\bautre relais\b/.test(comparableText(description ?? '')));
  const relayBound = stage === 'ready_for_pickup' || collected || !(stage && SETTLED.has(stage))
    && /\bva etre prochainement depose\b/.test(comparableText(announced?.event.description ?? ''));
  const relay = $('.infosRelais').first();
  const point = relayBound
    ? [relay.find('.relaisName span').first(), ...relay.find('.address').first().contents().get().map((line) => $(line))]
      .map((line) => clean(line.text(), 200)).filter(Boolean).join('\n') : '';
  const sender = senderOf(banner.find('h1').first().text());
  const latestDay = parsedEvents[0]?.timestamp;
  const appointment = appointmentDay(banner.find('.divRDV .tdText').first().text());
  // A missed delivery has a next round only in the banner, on a day after the missed one.
  const next = appointment ?? planned;
  const expected = stage === 'failed_attempt'
    ? appointment && latestDay !== undefined && Date.parse(`${appointment}T00:00:00Z`) > latestDay ? appointment : null
    : next && !(stage && SETTLED.has(stage)) && latestDay !== undefined && Date.parse(`${next}T00:00:00Z`) >= latestDay ? next : null;
  const sentBack = (stage === 'exception' || stage === 'failed_attempt')
    && $('.NoInstNoRecla').get().some((note) => SENT_BACK.test(comparableText($(note).text())));
  return {
    status,
    // The banner's stage, as the map reads it, so the sync does not read the banner again by the shared rules.
    ...(current.stage ? { current_stage: current.stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: summary,
    last_update: null,
    ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: expected,
    ...(point ? { pickup_point: point } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...recipient,
    ...(destination ? { destination_country: destination } : {}),
    timezone: TIMEZONE,
    // "Incident - veuillez contacter votre expéditeur" is all the row says of some parcels sent back.
    ...(sentBack ? { return_state: 'under_way' } : {}),
    events,
  };
}

export interface ColisPriveTrackerOptions {
  timeoutMs?: number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

export class ColisPriveTracker {
  readonly timeoutMs: number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;

  constructor(options: ColisPriveTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('Colis Privé timeout must be positive');
    }
    this.#fetcher = options.fetcher;
    this.#userAgent = userAgentOf(options.userAgent);
  }

  async fetch(rawCredential: string, rawPostcode = '', context: TrackingContext = {}): Promise<CarrierResult> {
    const credential = normalizeColisPriveCredential(rawCredential, rawPostcode);
    const budget = lookupBudget(context, this.timeoutMs);
    const request = (url: string) => fetchBounded(url, {
      signal: budget.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'User-Agent': this.#userAgent,
      },
    }, {
      provider: 'Colis Privé tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      redirect: 'manual',
      allowHttpError: true,
      fetcher: this.#fetcher,
    });
    const url = colisPriveTrackingUrl(credential);
    let { response, bytes } = await request(url);
    // The site moving to another of its hosts keeps the page and its query: that move is followed once.
    const moved = movedHost(response, url);
    if (moved) ({ response, bytes } = await request(moved));

    // An unknown shipment is bounced to the search page instead of answering 404.
    if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
      throw new ColisPriveTrackingError();
    }
    if (!response.ok) {
      throw new UpstreamHttpError('Colis Privé tracking', response.status);
    }
    return parseColisPriveTrackingHtml(decodeText(bytes), credential);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ColisPriveTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'colis-prive',
    steps: ['direct'],
    // The postcode ends the number, or a bare number carries it apart.
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context),
    // Recognition gets no postcode, so a bare 12-character number reads as unknown.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, '', context),
      () => isColisPriveCredential(number.trim().toLocaleUpperCase('en-US'))),
  };
};
