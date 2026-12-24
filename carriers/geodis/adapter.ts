/**
 * GEODIS: the anonymous recipient lookup behind espace-client.geodis.com.
 *
 * One bounded signed POST per lookup ('direct' step). The response describes the
 * whole consignment: sender and recipient blocks, addresses, per-scan
 * "complementary information" and links to delivery documents. `parse()` builds
 * its result from an allowlist of status, timeline, operational-location, sender
 * name, recipient name and address, service and weight fields, with each scan's
 * complementary information, so nothing else reaches the result or the logs.
 */

import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { lookupBudget, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { openSlot, windowEstimate } from '../../core/result/window.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode } from '../../core/time/index.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import type { Stage } from '../../generated/catalog.js';
import { classifyStatus, comparableText, includesAny, type ClassifiedStatus } from './status.js';

export { classifyStatus } from './status.js';

const PROVIDER = 'GEODIS';
const TRACKING_ENDPOINT =
  'https://espace-client.geodis.com/services/api/destinataire/recherche-envoi-anonyme';
const TRACKING_PAGE = 'https://espace-client.geodis.com/services/destinataires/';
const SIGNED_API_PATH = 'api/destinataire/recherche-envoi-anonyme';
const PUBLIC_SPA_APP_ID = '$DESTINATAIRE';
// This is a public client identifier shipped in GEODIS's anonymous recipient SPA,
// not an account credential. It can rotate when that SPA is deployed.
const PUBLIC_SPA_APP_KEY = '21aed7a2f03d45ab9cbcd61cd7a2461d'; // gitleaks:allow
const LANGUAGE = 'fr';
const TIMEZONE = 'Europe/Paris';
const MAX_RESPONSE_BYTES = 1_000_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_EVENTS_TO_RETURN = 100;
const MAX_WEIGHT_KG = 100_000;
/**
 * The timeline steps follow the delivery route, and the page only turns the
 * current one red when the recipient has to act. A newest scan reporting a
 * missed delivery, a problem, a return or a parcel held for collection wins
 * over the step.
 */
const SCAN_FIRST_STAGES: ReadonlySet<Stage> = new Set(['failed_attempt', 'exception', 'returned', 'ready_for_pickup']);

interface ParsedEvent {
  event: CarrierEvent;
  /** The scan's sentence alone, which gives its stage. */
  wording: string;
  status: CarrierStatus;
  stage: Stage | undefined;
  timestamp: number;
  index: number;
}

/**
 * The endpoint reports a calendar day per group and a wall clock per scan, both
 * as display strings and never with an offset. A scan keeps them as a wall clock
 * in `local_time`, or its day alone, and the number below is only a sort key,
 * built in UTC so ordering never shifts with a DST boundary.
 */
function dateTimestamp(value: string): number | null {
  let match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  let year: number;
  let month: number;
  let day: number;
  if (match) {
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  } else {
    match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  }
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    ? timestamp
    : null;
}

function eventTime(dateValue: unknown, timeValue: unknown): { local: string; timestamp: number } | null {
  const timestamp = dateTimestamp(paddedDate(clean(dateValue, 32)));
  if (timestamp === null) return null;
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(paddedDate(clean(timeValue, 16)));
  if (!match) return { local: day, timestamp };
  const withClock = timestamp
    + Number(match[1]) * 3_600_000
    + Number(match[2]) * 60_000
    + Number(match[3] ?? 0) * 1_000;
  return { local: `${day}T${match[1]}:${match[2]}:${match[3] ?? '00'}`, timestamp: withClock };
}

function expectedDelivery(value: unknown): string | null {
  const raw = paddedDate(clean(value, 32));
  const french = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const date = french
    ? `${french[3]}-${french[2]}-${french[1]}`
    : iso
      ? raw
      : '';
  return date && dateTimestamp(date) !== null ? date : null;
}

// "Livraison estimée aujourd'hui entre 13h20 et 15h50.", compared without accents or punctuation.
const ROUND_WINDOW = /\baujourd hui entre (\d{1,2})h(\d{2})? et (\d{1,2})h(\d{2})?\b/;

/**
 * The window of the day's round, which the page prints as a sentence, on the day of the lookup in
 * Paris; its day alone once the window has passed.
 */
function roundWindow(content: JsonObject, now: number): string | null {
  if (content.isCreneauPassage !== true) return null;
  const match = ROUND_WINDOW.exec(comparableText(clean(content.libellePassage, 300)));
  if (!match) return null;
  const today = DateTime.fromMillis(now, { zone: TIMEZONE });
  const at = (hour: string, minute = '00') => `${today.toISODate()} ${hour.padStart(2, '0')}:${minute}`;
  const window = windowEstimate(at(match[1]!, match[2]), at(match[3]!, match[4])).expected_delivery;
  return window && openSlot(window, today.toFormat('yyyy-MM-dd HH:mm'));
}

/** A scan's sentence, with the information GEODIS adds to it in brackets. */
function withInformation(wording: string, information: unknown): string {
  const known = comparableText(wording);
  const notes = (Array.isArray(information) ? information : [])
    .map((note: unknown) => (typeof note === 'string' ? clean(note, 300) : ''))
    .filter((note, index, all) => /\p{L}/u.test(note) && !known.includes(comparableText(note)) && all.indexOf(note) === index);
  return notes.length ? `${wording} (${notes.join(', ')})` : wording;
}

function parseEvents(content: JsonObject): ParsedEvent[] {
  if (!Array.isArray(content.listJoursSuivis)) return [];
  const parsed: ParsedEvent[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const rawDay of content.listJoursSuivis) {
    if (!isRecord(rawDay) || !Array.isArray(rawDay.suivis)) continue;
    for (const rawEvent of rawDay.suivis) {
      const currentIndex = index++;
      if (!isRecord(rawEvent)) continue;
      const time = eventTime(rawDay.dateSuivi, rawEvent.heureSuivi);
      const wording = clean(rawEvent.libelleSuivi);
      if (!time || !wording) continue;
      const description = withInformation(wording, rawEvent.listInformationsComplementaires);
      const location = clean(rawEvent.libelleCentre, 160);
      const identity = JSON.stringify([time.local, location, description]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const classified = classifyStatus(wording);
      parsed.push({
        wording,
        event: {
          local_time: time.local,
          location,
          description,
          // Unmapped wording carries no stage: the sync classifies and records it.
          ...(classified.stage ? { stage: classified.stage } : {}),
        },
        status: classified.status,
        stage: classified.stage,
        timestamp: time.timestamp,
        index: currentIndex,
      });
    }
  }
  parsed.sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  return parsed.slice(0, MAX_EVENTS_TO_RETURN);
}

function activeTimelineLabel(content: JsonObject): string {
  if (!isRecord(content.timeline) || !Array.isArray(content.timeline.listTimesteps)) return '';
  for (const rawStep of content.timeline.listTimesteps) {
    if (isRecord(rawStep) && rawStep.actif === true) return clean(rawStep.libelle);
  }
  return '';
}

/**
 * Where a consignment stands when its active step has a label the map does not know: at the last step it passed whose
 * label the map knows. The steps follow the delivery route, and the ones after the active one are still to come.
 */
function passedStep(content: JsonObject): ClassifiedStatus {
  const steps = isRecord(content.timeline) && Array.isArray(content.timeline.listTimesteps) ? content.timeline.listTimesteps.filter(isRecord) : [];
  const passed = steps.slice(0, Math.max(0, steps.findIndex((step) => step.actif === true)));
  return passed.reverse().map((step) => classifyStatus(clean(step.libelle))).find((step) => step.stage) ?? { status: 'unknown' };
}

/**
 * The name the page prints after "Envoyé par". The page falls back to the
 * sender's contact person when the name is empty; that is a person, so it is
 * not read.
 */
function senderName(content: JsonObject): string {
  return isRecord(content.expediteur) ? clean(content.expediteur.nom, 120) : '';
}

/** The recipient's name, and the delivery address and country as the page prints them. */
function recipient(content: JsonObject): { name: string; address: string; country: string } {
  const block = isRecord(content.destinataire) ? content.destinataire : {};
  const join = (parts: unknown[], separator: string) => parts.map((part) => clean(part, 200)).filter(Boolean).join(separator);
  return {
    name: clean(block.nom, 120),
    address: join([join([block.adresse1, block.adresse2], ', '), join([block.codePostal, block.ville], ' ')], '\n'),
    country: isRecord(block.pays) ? countryCode(block.pays.code) ?? '' : '',
  };
}

/** The service the page prints after "Prestation". */
function serviceName(content: JsonObject): string {
  return isRecord(content.prestationCommerciale) ? clean(content.prestationCommerciale.libelle, 80) : '';
}

/** The consignment weight, which the page prints in kilograms. */
function weightKg(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_WEIGHT_KG ? value : null;
}

/**
 * Kept as a named class because the grouped live suite matches on its name. It
 * is a plain `NotFoundError`.
 */
export class GeodisTrackingError extends NotFoundError {
  constructor() {
    super(PROVIDER);
    this.name = 'GeodisTrackingError';
  }
}

function isNotFoundCode(value: unknown): boolean {
  const code = comparableText(clean(value, 100));
  return includesAny(code, ['envoi non trouve', 'shipment not found', 'tracking not found']);
}

export function normalizeGeodisTrackingNumber(raw: string): string {
  const trackingNumber = raw.trim().toLocaleUpperCase('en-US');
  if (!/^1G[A-Z0-9]{10}$/.test(trackingNumber)) {
    throw new InvalidInputError(PROVIDER, 'GEODIS tracking numbers must start with 1G and contain 12 letters and digits');
  }
  return trackingNumber;
}

export function geodisTrackingUrl(): string {
  return TRACKING_ENDPOINT;
}

export function geodisRequestBody(rawTrackingNumber: string): string {
  return JSON.stringify({ noSuivi: normalizeGeodisTrackingNumber(rawTrackingNumber) });
}

export function geodisServiceHeader(
  rawTrackingNumber: string,
  timestamp: number,
  language = LANGUAGE,
): string {
  const trackingNumber = normalizeGeodisTrackingNumber(rawTrackingNumber);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new TypeError('GEODIS signature timestamp must be a positive integer');
  }
  if (!/^[a-z]{2}$/.test(language)) throw new TypeError('GEODIS signature language is invalid');
  const body = geodisRequestBody(trackingNumber);
  const material = [
    PUBLIC_SPA_APP_KEY,
    PUBLIC_SPA_APP_ID,
    String(timestamp),
    language,
    SIGNED_API_PATH,
    body,
  ].join(';');
  const digest = createHash('sha256').update(material).digest('hex');
  return [PUBLIC_SPA_APP_ID, String(timestamp), language, digest].join(';');
}

export function parseGeodisTrackingResponse(
  payload: unknown,
  rawTrackingNumber: string,
  now = Date.now(),
): CarrierResult {
  const trackingNumber = normalizeGeodisTrackingNumber(rawTrackingNumber);
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') {
    throw new SchemaError(PROVIDER, 'GEODIS returned an invalid tracking response');
  }
  if (!payload.ok) {
    if (isNotFoundCode(payload.codeErreur)) throw new GeodisTrackingError();
    // A rejection we cannot read proves nothing about the shipment.
    throw new IndeterminateError(PROVIDER, 'GEODIS tracking is unavailable');
  }
  if (!isRecord(payload.contenu)) {
    throw new SchemaError(PROVIDER, 'GEODIS returned incomplete tracking details');
  }
  const content = payload.contenu;
  const responseNumber = clean(content.noSuivi, 32).toLocaleUpperCase('en-US');
  if (!/^1G[A-Z0-9]{10}$/.test(responseNumber)) {
    throw new SchemaError(PROVIDER, 'GEODIS returned an invalid shipment number');
  }
  if (responseNumber !== trackingNumber) {
    throw new SchemaError(PROVIDER, 'GEODIS returned a different shipment');
  }

  const parsedEvents = parseEvents(content);
  const events = parsedEvents.map(({ event }) => event);
  const timelineLabel = activeTimelineLabel(content);
  const latestDescription = parsedEvents[0]?.wording ?? '';
  const newestStage = parsedEvents[0]?.stage;
  const scanFirst = newestStage !== undefined && SCAN_FIRST_STAGES.has(newestStage);
  const fromScan = scanFirst || !timelineLabel;
  const current = classifyStatus((fromScan ? latestDescription : timelineLabel) || 'Tracking information received');
  const latestKnown = parsedEvents.find((event) => event.status !== 'unknown');
  const known = current.status !== 'unknown' ? current : latestKnown ?? passedStep(content);
  let { status, stage } = known;
  if (content.etatLivre === true || content.etatRetire === true) {
    status = 'delivered';
    stage = 'delivered';
  } else if (content.finDeVie === true && status !== 'delivered') {
    status = 'exception';
    stage = stage === 'returned' ? 'returned' : 'exception';
  }
  const isFinal = content.etatLivre === true
    || content.etatRetire === true
    || content.finDeVie === true;
  const sender = senderName(content);
  const receiver = recipient(content);
  const weight = weightKg(content.poids);
  const service = serviceName(content);

  return {
    status,
    ...(stage ? { current_stage: stage } : {}),
    last_status_text: (fromScan ? events[0]?.description : timelineLabel) || 'Tracking information received',
    last_update: null,
    ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: isFinal
      ? null
      : roundWindow(content, now)
        ?? expectedDelivery(content.dateLivraisonPrevue)
        ?? expectedDelivery(content.dateLivraisonSouhaitee),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver.name ? { receiver_name: receiver.name } : {}),
    ...(receiver.address ? { receiver_address: receiver.address } : {}),
    ...(receiver.country ? { destination_country: receiver.country } : {}),
    ...(service ? { service_name: service } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    timezone: TIMEZONE,
    // An anonymous reply, delivered or not, can carry the timeline step alone, without scans.
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}

export interface GeodisTrackerOptions {
  timeoutMs?: number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

export class GeodisTracker {
  readonly timeoutMs: number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;

  constructor(options: GeodisTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('GEODIS timeout must be positive');
    }
    this.#fetcher = options.fetcher;
    this.#userAgent = userAgentOf(options.userAgent);
  }

  async fetch(rawTrackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const trackingNumber = normalizeGeodisTrackingNumber(rawTrackingNumber);
    const budget = lookupBudget(context, this.timeoutMs);
    const body = geodisRequestBody(trackingNumber);
    const timestamp = Date.now();
    const { bytes } = await fetchBounded(geodisTrackingUrl(), {
      method: 'POST',
      signal: budget.signal,
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'Content-Type': 'application/json',
        Origin: 'https://espace-client.geodis.com',
        Referer: TRACKING_PAGE,
        'User-Agent': this.#userAgent,
        'X-GEODIS-Service': geodisServiceHeader(trackingNumber, timestamp),
      },
      body,
    }, {
      provider: 'GEODIS tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      fetcher: this.#fetcher,
    });
    return parseGeodisTrackingResponse(parseJsonBytes(bytes, PROVIDER), trackingNumber);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new GeodisTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'geodis',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
