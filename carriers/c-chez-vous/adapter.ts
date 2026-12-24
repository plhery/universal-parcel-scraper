/**
 * C Chez Vous: the public order-tracking page at cchezvous.fr/suivi-colis.
 *
 * One bounded GET per lookup ('direct' step). The page embeds its whole order
 * record as JSON in a `<tracking :tracking-results="…">` attribute: the shop,
 * the recipient's name, address, phone and e-mail, the ordered articles and the
 * booked time window sit next to the per-parcel step. `parse()` reads the
 * delivery type, the step, the delivery date and its window, the shop's name
 * and the recipient's name and address; not the phone, the e-mail or the
 * articles.
 *
 * The order reference alone opens that page, so it is part of the tracking
 * credential: never log it, quote it in an issue, or put a real one in a
 * fixture.
 */

import { load } from '../../core/transport/html.js';
import { accepted, lookupBudget, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { windowEstimate } from '../../core/result/window.js';
import { UpstreamHttpError, clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { UNKNOWN_STEP, UNKNOWN_STEP_DESCRIPTION, deliveryKind, parcelStep, stepDetails } from './status.js';

export { STEP_DETAILS, stepDetails } from './status.js';

const PROVIDER = 'C Chez Vous';
const TRACKING_BASE = 'https://www.cchezvous.fr/suivi-colis';
const TIMEZONE = 'Europe/Paris';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1_000_000;
// Goods a customer sold on the shop's site, and goods taken back from one: their sender and recipient are not the shop and its customer.
const RESOLD: ReadonlySet<unknown> = new Set(['R2C', 'REP']);

const FRENCH_POSTCODE = /^(?:0[1-9]|[1-8]\d|9[0-5]|97|98)\d{3}$/;
const NOT_FOUND_PATTERN = /commande est introuvable|commande introuvable/i;
// The booked window on the Paris clock, as `dateMessage` words it: "Entre 08h00 et 13h00".
const WINDOW = /^entre\s+([01]\d|2[0-3])h([0-5]\d)\s+et\s+([01]\d|2[0-3])h([0-5]\d)$/i;

/**
 * The embedded record carries ISO timestamps for the delivery appointment. Only
 * the calendar day is kept, its hours coming from `dateMessage`, so no
 * `core/time` policy applies: the day is read off the string, and a string
 * `Date.parse` refuses is dropped.
 */
function normalizedIsoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(candidate);
  if (!match || Number.isNaN(Date.parse(candidate))) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** A parcel's booked window, "08:00" to "13:00", or null. */
function bookedWindow(value: unknown): [string, string] | null {
  const match = typeof value === 'string' ? WINDOW.exec(value.trim()) : null;
  return match ? [`${match[1]}:${match[2]}`, `${match[3]}:${match[4]}`] : null;
}

/**
 * The latest appointment day, with the window its parcels are booked in on the
 * Paris clock when each of them gives one: "2024-01-02 08:00–13:00".
 */
function appointmentEstimate(parcels: readonly Record<string, unknown>[]): string | null {
  const booked = parcels
    .map((parcel) => ({ day: normalizedIsoDate(parcel.date), window: bookedWindow(parcel.dateMessage) }))
    .filter((entry): entry is { day: string; window: [string, string] | null } => entry.day !== null);
  const day = booked.map((entry) => entry.day).sort().at(-1);
  if (!day) return null;
  const windows = booked.filter((entry) => entry.day === day).map((entry) => entry.window);
  if (windows.some((window) => window === null)) return day;
  const from = windows.map((window) => window![0]).sort()[0]!;
  const to = windows.map((window) => window![1]).sort().at(-1)!;
  return windowEstimate(`${day} ${from}`, `${day} ${to}`).expected_delivery ?? day;
}

function normalizeResponseCredential(value: unknown): string {
  if (typeof value !== 'string') {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned an invalid shipment number');
  }
  try {
    return normalizeCChezVousCredential(value);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned an invalid shipment number', { cause: error });
  }
}

export function normalizeCChezVousCredential(raw: string): string {
  const value = raw.trim().toLocaleUpperCase('en-US').replace(/\s/g, '');
  const composite = /^([A-Z0-9]{11})--(\d{5})$/.exec(value);
  if (composite) {
    if (!FRENCH_POSTCODE.test(composite[2]!)) {
      throw new InvalidInputError(PROVIDER, 'C Chez Vous tracking contains an invalid French postcode');
    }
    return `${composite[1]}--${composite[2]}`;
  }

  // Shared package normalization removes punctuation. The only documented compact
  // composite form has an 11-character order followed by its 5-digit postcode.
  const compactComposite = /^([A-Z0-9]{11})(\d{5})$/.exec(value);
  if (compactComposite) {
    if (!FRENCH_POSTCODE.test(compactComposite[2]!)) {
      throw new InvalidInputError(PROVIDER, 'C Chez Vous tracking contains an invalid French postcode');
    }
    return `${compactComposite[1]}--${compactComposite[2]}`;
  }

  // A shop's own reference can hold an underscore, which the page's address needs.
  if (!/^(?=.*\d)[A-Z0-9](?:_?[A-Z0-9]){7,14}$/.test(value)) {
    throw new InvalidInputError(PROVIDER, 'C Chez Vous tracking requires an 8- to 15-character order number, or an 11-character order followed by -- and a French postcode');
  }
  return value;
}

export function cChezVousTrackingUrl(rawCredential: string): string {
  const credential = normalizeCChezVousCredential(rawCredential);
  return `${TRACKING_BASE}/${encodeURIComponent(credential)}`;
}

export function parseCChezVousTrackingHtml(
  html: string,
  rawCredential: string,
): CarrierResult {
  const credential = normalizeCChezVousCredential(rawCredential);
  if (!html.trim()) throw new SchemaError(PROVIDER, 'C Chez Vous returned an empty tracking response');
  if (NOT_FOUND_PATTERN.test(html)) throw new NotFoundError(PROVIDER);

  const $ = load(html);
  const tracking = $('tracking').first();
  const encodedResult = tracking.attr(':tracking-results')
    ?? tracking.attr('v-bind:tracking-results');
  if (!encodedResult) throw new SchemaError(PROVIDER, 'C Chez Vous did not return tracking details');

  let payload: unknown;
  try {
    payload = JSON.parse(encodedResult);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned an invalid tracking response', { cause: error });
  }
  if (!isRecord(payload)) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned an invalid tracking response');
  }

  const responseCredential = normalizeResponseCredential(payload.package_number);
  if (responseCredential !== credential) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned a different shipment');
  }
  const displayedCredential = clean($('.title--tertiary').first().text(), 64);
  if (displayedCredential
    && normalizeResponseCredential(displayedCredential) !== credential) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned a different shipment');
  }

  const parcels = Array.isArray(payload.parcels) ? payload.parcels.filter(isRecord) : [];
  if (parcels.length === 0) {
    throw new SchemaError(PROVIDER, 'C Chez Vous returned incomplete tracking details');
  }
  const kind = deliveryKind(payload.delivery_type);
  const steps = parcels.map((parcel) => parcelStep(parcel.parcelStep, kind));
  // A multi-parcel order is complete only when its least-advanced parcel is complete,
  // and a parcel on a step we do not know makes the whole order unknown.
  const currentStep = steps.includes(UNKNOWN_STEP) ? UNKNOWN_STEP : Math.min(...steps);
  const current = stepDetails(currentStep, kind);
  const expectedDelivery = appointmentEstimate(parcels);
  // Every parcel of an order goes to one place. `pickupName` and `address` are the recipient's, or on a
  // pickup-point order the point's, which the page links to its map. On a resold order nothing says whose they are.
  const type = payload.delivery_type;
  const name = parcels.map((parcel) => clean(parcel.pickupName, 160)).find(Boolean);
  const address = parcels.map((parcel) => clean(parcel.address, 300)).find(Boolean);
  const recipient = kind === 'home' && !RESOLD.has(type) ? { name, address } : {};
  const point = kind === 'pickup' && (current?.stage === 'ready_for_pickup' || current?.stage === 'delivered') ? [name, address].filter(Boolean).join('\n') : '';
  // The page's "Commandé sur": the marketplace's or shop's name, as its script picks it. For the type `R2C`
  // the script calls it "Produit vendu sur": the goods come from somebody who sold them there. `REP` takes goods back.
  const shop = RESOLD.has(type) ? ''
    : (isRecord(payload.eDealer) ? clean(payload.eDealer.name, 160) : '') || clean(payload.shop_name, 160);

  return {
    status: current?.status ?? 'unknown',
    ...(current ? { current_stage: current.stage } : {}),
    last_status_text: current?.description ?? UNKNOWN_STEP_DESCRIPTION,
    last_update: null,
    // The appointment of a take-back is the day the goods are collected.
    expected_delivery: current?.status === 'delivered' || type === 'REP' ? null : expectedDelivery,
    ...(shop ? { sender_name: shop } : {}),
    ...(recipient.name ? { receiver_name: recipient.name } : {}),
    ...(recipient.address ? { receiver_address: recipient.address } : {}),
    ...(point ? { pickup_point: point } : {}),
    timezone: TIMEZONE,
    events: [{
      description: current?.description ?? UNKNOWN_STEP_DESCRIPTION,
      // An unknown step carries no stage: the sync classifies and records it.
      ...(current ? { stage: current.stage } : {}),
    }],
  };
}

export interface CChezVousTrackerOptions {
  timeoutMs?: number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

export class CChezVousTracker {
  readonly timeoutMs: number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;

  constructor(options: CChezVousTrackerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('C Chez Vous timeout must be positive');
    }
    this.#fetcher = options.fetcher;
    this.#userAgent = userAgentOf(options.userAgent);
  }

  async fetch(rawCredential: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const credential = normalizeCChezVousCredential(rawCredential);
    const budget = lookupBudget(context, this.timeoutMs);
    const { response, bytes } = await fetchBounded(cChezVousTrackingUrl(credential), {
      signal: budget.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'User-Agent': this.#userAgent,
      },
    }, {
      provider: 'C Chez Vous tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      redirect: 'manual',
      allowHttpError: true,
      fetcher: this.#fetcher,
    });

    // An unknown order is redirected back to the tracking form instead of a 404.
    if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
      throw new NotFoundError(PROVIDER);
    }
    if (!response.ok) throw new UpstreamHttpError('C Chez Vous tracking', response.status);
    return parseCChezVousTrackingHtml(decodeText(bytes), credential);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CChezVousTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'c-chez-vous',
    steps: ['direct'],
    // The postcode, when the order needs one, is already part of the stored number.
    track: (input, context) => tracker.fetch(input.number, context),
    // The order page binds the whole reference, and an unknown order redirects to the form.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCChezVousCredential(number))),
  };
};
