import {
  carrierErrorKind, ChallengeError, InputRequiredError, NotFoundError, RateLimitedError, SchemaError, TransportError,
  UpstreamHttpError,
} from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HoldKind } from '../../core/runner/holds.js';
import { type PointAnswer, PostcodePoints } from '../../core/runner/postcodePoint.js';
import { ReadWindow } from '../../core/runner/readWindow.js';
import { errorTypeOf, outcomeOf, safeRecorder, type StepRecorder } from '../../core/telemetry/index.js';
import type { DevToolsCapture } from '../../core/transport/devtoolsBrowser.js';
import { type DevToolsRequest, onDevToolsPage } from '../../core/transport/devtoolsPage.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { clean, matchingShipment, PROVIDER, refusedPostcode } from './record.js';

const DATA_PATH = '/int-verfolgen/data';
const PAGE = 'https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html';
const MAX_BYTES = 2_000_000;
/** The page answers in about ten seconds; under this a visit is not started, and none takes longer than the most. */
const LEAST_MS = 14_000;
const MOST_MS = 25_000;
/** The visits the page gets in a day, for all parcels together. */
const VISITS_A_DAY = 20;
const DAY_MS = 86_400_000;
/** How long every parcel leaves the page after it refused the browser. */
const REFUSED_REST_MS = 2 * 3_600_000;
/** How long one parcel leaves it after a visit that found no point, and after one that failed. */
const POINTLESS_REST_MS = 12 * 3_600_000;
const FAILED_REST_MS = 3 * 3_600_000;
/** The page's cookie question, which lies over its form. */
const CONSENT = '//button[starts-with(normalize-space(.), "Alle ablehnen") or starts-with(normalize-space(.), "Alle akzeptieren")]';
/** The form's one field, for the delivery postcode. */
const FIELD = '//form//input[@type="text" and @maxlength="15"]';

// The waiting scan links the place on DHL's map: "in der <a …>Packstation 999, Teststraße 9, 99999 Teststadt</a>".
const LINK = /<a\b[^>]*\bdhl-standorte-finden\b[^>]*>([\s\S]*?)<\/a>/i;
const PLACE = /^(Packstation \d{1,4}|(?:Post)?filiale(?: \d{1,4}(?=,))?|(?:DHL )?Paketshop(?: \d{1,4}(?=,))?),? (\S.*\b\d{5} \S.*)$/i;

/** Where DHL says the parcel is when it is not the place it was meant for: "liegt jetzt in der Filiale". */
function dropPoint(delivery: JsonObject): string | null {
  const place = delivery.hasPickupLocationMismatch === true && isRecord(delivery.dropPoint) ? delivery.dropPoint : null;
  if (!place) return null;
  const street = [clean(place.street, 160), clean(place.houseNumber, 20)].filter(Boolean).join(' ');
  const town = [clean(place.postalCode, 10), clean(place.city)].filter(Boolean).join(' ');
  const station = place.typeKey === 'PACKAGE_STATION', number = clean(place.pickupLocationId, 10);
  if (!street || !/^\d{5} \S/.test(town) || (station && !/^\d{1,4}$/.test(number))) return null;
  return `${station ? `Packstation ${number}` : clean(place.locationDetails) || 'Filiale'}\n${street}, ${town}`;
}

/**
 * The branch or Packstation where a parcel waits, its name on the first line and its address on the second, as DHL's
 * page words it once the delivery postcode is given. Null when the record names none: `search` never does.
 */
export function pickupPoint(shipment: JsonObject): string | null {
  const details = isRecord(shipment.sendungsdetails) ? shipment.sendungsdetails : {};
  const moved = dropPoint(isRecord(details.zustellung) ? details.zustellung : {});
  if (moved) return moved;
  const history = isRecord(details.sendungsverlauf) ? details.sendungsverlauf : {};
  const linked = (Array.isArray(history.events) ? history.events : []).filter(isRecord).flatMap((event) => {
    const link = typeof event.status === 'string' ? LINK.exec(event.status)?.[1] : undefined;
    return link === undefined ? [] : [{ time: Date.parse(String(event.datum)) || 0, link: clean(link, 300).replace(/ +,/g, ',') }];
  }).sort((left, right) => right.time - left.time)[0];
  const place = linked ? PLACE.exec(linked.link) : null;
  return place ? `${place[1]}\n${place[2]}` : null;
}

/** Whether DHL's page has more to show of the parcel to a reader who gives the delivery postcode. */
export function asksPostcodeForMore(shipment: JsonObject): boolean {
  return isRecord(shipment.sendungsdetails) && shipment.sendungsdetails.mehrInformationenVerfuegbar === true;
}

interface Visit { endpoint: string; number: string; postcode: string; timeoutMs: number; signal?: AbortSignal }

/** Whether a request is the page's own for this parcel: the search it opens with. */
function searches(number: string): (request: DevToolsRequest) => boolean {
  return ({ url, method }) => {
    const { pathname, searchParams } = new URL(url);
    return method === 'GET' && pathname === `${DATA_PATH}/search` && searchParams.get('piececode') === number;
  };
}

/** Whether a request sends this parcel and this postcode. */
function sends(number: string, postcode: string): (request: DevToolsRequest) => boolean {
  return ({ url, method, body }) => {
    if (method !== 'POST' || new URL(url).pathname !== `${DATA_PATH}/shipment` || !body) return false;
    try {
      const sent: unknown = JSON.parse(body);
      return isRecord(sent) && sent.piececode === number && sent.zip === postcode;
    } catch { return false; }
  };
}

/**
 * DHL's reply to the delivery postcode typed in its tracking page, in a browser of the host's reached over the DevTools
 * protocol. DHL answers this request to its own page in an ordinary browser and refuses it to plain HTTP. The page is
 * used as a reader uses it: the cookie question is declined, the field clicked, the postcode typed and sent with Enter.
 */
export async function askWithPostcode({ endpoint, number, postcode, timeoutMs, signal }: Visit): Promise<DevToolsCapture> {
  return onDevToolsPage({ provider: PROVIDER, endpoint, timeoutMs, maxBytes: MAX_BYTES, signal }, async (page) => {
    const searched = page.reply(searches(number)), answered = page.reply(sends(number, postcode));
    await page.open(`${PAGE}?${new URLSearchParams({ piececode: number })}`);
    const search = await searched(15_000);
    if ((page.documentStatus ?? 0) >= 400 || (search && search.status >= 400)) {
      throw new ChallengeError(PROVIDER, 'DHL refused its tracking page to the browser', { reason: 'point_refused' });
    }
    if (!search) throw new TransportError(PROVIDER, 'DHL’s tracking page did not ask for the parcel');
    await page.pause(2_000 + Math.random() * 800);
    const consent = await page.find(CONSENT);
    if (consent) {
      await page.hand.click(consent);
      await page.pause(1_200 + Math.random() * 500);
    }
    const field = await page.find(FIELD);
    if (!field) throw new SchemaError(PROVIDER, 'DHL’s tracking page has no field for the postcode', { reason: 'point_unread' });
    await page.hand.click(field);
    await page.pause(300 + Math.random() * 200);
    await page.hand.type(postcode);
    await page.pause(400 + Math.random() * 300);
    await page.hand.enter();
    const answer = await answered(12_000);
    if (!answer) throw new TransportError(PROVIDER, 'DHL’s tracking page did not send the postcode');
    return answer;
  });
}

/** The point DHL's reply to the postcode names. A wrong postcode, a reply without a point and a refusal are errors. */
export function readPointReply({ status, body }: DevToolsCapture, number: string): string {
  let payload: unknown;
  try { payload = JSON.parse(body ?? ''); } catch { payload = undefined; }
  if (status !== 200) {
    const refused = status < 500 ? refusedPostcode(payload) : null;
    if (refused) throw refused;
    if (status === 429) throw new RateLimitedError(PROVIDER);
    // DHL's check turns a browser away with a 406 that says only that something went wrong.
    if ([401, 403, 406].includes(status)) throw new ChallengeError(PROVIDER, 'DHL refused the postcode to the browser', { status, reason: 'point_refused' });
    throw new UpstreamHttpError(PROVIDER, status);
  }
  const shipment = matchingShipment(payload, number);
  const point = pickupPoint(shipment);
  if (point) return point;
  if (JSON.stringify(shipment).includes('dhl-standorte-finden')) {
    throw new SchemaError(PROVIDER, 'DHL words the pickup point otherwise', { reason: 'point_unread' });
  }
  throw new NotFoundError(PROVIDER, 'DHL names no pickup point for the parcel', { reason: 'no_point' });
}

let refusedUntil = 0;
const refusals = new HoldKind('dhl-point-refused', (_key, until) => {
  refusedUntil = Math.max(refusedUntil, Math.min(until, Date.now() + REFUSED_REST_MS));
});
const visits = new ReadWindow(PROVIDER, 'dhl point', VISITS_A_DAY, DAY_MS);
let visiting = false;

// Every tracker in the process shares the points, and the page's allowance.
const points = new PostcodePoints({ carrier: 'dhl', timeoutMs: MOST_MS });

/**
 * Adds the branch or Packstation where a parcel waits, asked of DHL's page with the delivery postcode. The history
 * stands without it. The page is visited once for a parcel and its wait, one parcel at a time and `VISITS_A_DAY` at
 * most, and left alone for a while after it refuses the browser. A visit is recorded as the lookup's `point` step:
 * `ok` with a point, and else why there is none.
 */
export function addPickupPoint(result: CarrierResult, options: { endpoint: string; number: string; postcode: string | null; attempt: number;
  remainingMs: number; signal?: AbortSignal; recorder: StepRecorder }): Promise<CarrierResult> {
  const { endpoint, number, signal } = options;
  return points.add(result, options, async (postcode, timeoutMs): Promise<PointAnswer> => {
    if (timeoutMs < LEAST_MS || visiting || refusedUntil > Date.now() || !visits.tryTake()) return {};
    const started = performance.now();
    const record = (error?: unknown) => safeRecorder(options.recorder).step({ carrier: 'dhl', step: 'point', attempt: options.attempt,
      outcome: error === undefined ? 'ok' : outcomeOf(error), errorType: error === undefined ? null : errorTypeOf(error),
      durationMs: Math.max(0, performance.now() - started), fallbackFrom: null, fallbackReason: null, fallbackErrorType: null,
      ...(error === undefined ? {} : { error }) });
    visiting = true;
    try {
      const point = readPointReply(await askWithPostcode({ endpoint, number, postcode, timeoutMs, signal }), number);
      record();
      return { point };
    } catch (error) {
      signal?.throwIfAborted();
      record(error);
      if (error instanceof InputRequiredError) return { refused: true, restMs: error.retryAfterMs };
      const kind = carrierErrorKind(error);
      if (kind === 'challenge' || kind === 'rate_limited') {
        refusedUntil = Date.now() + REFUSED_REST_MS;
        refusals.save('page', refusedUntil);
      }
      return { restMs: kind === 'not_found' || kind === 'schema' ? POINTLESS_REST_MS : FAILED_REST_MS };
    } finally {
      visiting = false;
    }
  });
}
