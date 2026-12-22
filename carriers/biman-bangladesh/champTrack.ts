import { accepted, recognizeFromLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { countryTimeZone, isoTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { stationClock, waybillHistory, type WaybillMove } from './champHistory.js';
import { freightAeroWaybill, type FreightAeroAirline } from './freightAero.js';
import { champMove } from './status.js';

/**
 * CHAMP's Track & Trace, track.champ.aero: a page an airline under `/<its code>`, whose script asks
 * `track_and_trace_bridge.asp` for up to ten waybills. CHAMP sets by airline whether the page loads
 * `non-captcha.js`; for the airlines read here it does, and the lookup needs the page's session cookies alone.
 */
export const CHAMP_TRACK = 'https://track.champ.aero';
export const champPageUrl = (airline: FreightAeroAirline): string => `${CHAMP_TRACK}/${airline.code.toLowerCase()}`;
export const champLookupUrl = (waybill: string, airline: FreightAeroAirline): string =>
  `${CHAMP_TRACK}/track_and_trace_bridge.asp?awb_number=${waybill}&airline_id=${airline.code.toLowerCase()}&version=`;

const MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 500;
// "14 Sep 2026 - 20:52", the station's wall clock.
const CLOCK = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) - (\d{2}:\d{2})$/;
// "HAN - Hanoi Noibai (VN)".
const STATION = /^([A-Z]{3}) - (.{1,80}?) \(([A-Z]{2})\)$/;
// "27 pieces 686.0 Kg physically received from VN986 13SEP26".
const FLIGHT = / ([A-Z0-9]{2}\d{1,4}[A-Z]?) (\d{2})([A-Z]{3})(\d{2})\b/;
const PIECES = /(?:^| - )(\d{1,6}) pieces? /;
// Cargo-IMP's code for a confirmed booking, which every booking on a flight ends with.
const CONFIRMED = / with status – KK$/;

const text = (value: unknown, max = 300): string => (typeof value === 'string' ? clean(value, max) : '');
const station = (value: unknown): RegExpExecArray | null => STATION.exec(text(value, 120));

interface Row extends WaybillMove { status: string; country: string; flight: string; flightDay: string }

/** One event, or null for one the station did not date. */
function readRow(value: unknown, { provider, name }: FreightAeroAirline): Row | null {
  const row = isRecord(value) ? value : {};
  const status = text(row.status, 100), sequence = row.sequence, stamp = text(row.timestamp, 40);
  const clock = stationClock(CLOCK.exec(stamp));
  if (!status || typeof row.timestamp !== 'string' || (stamp && !clock) || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0) {
    throw new SchemaError(provider, `${name} returned an invalid tracking event`);
  }
  const at = station(row.airport), move = champMove(status);
  const message = text(row.statusMsg).replace(CONFIRMED, '');
  const pieces = PIECES.exec(message), flight = FLIGHT.exec(message);
  const month = flight ? flight[3]!.charAt(0) + flight[3]!.slice(1).toLowerCase() : '';
  const flightDay = flight ? stationClock(/^(\d+) (\w+) (\d+) ([\d:]+)$/.exec(`${flight[2]} ${month} 20${flight[4]} 00:00`)).slice(0, 10) : '';
  // A departure without a clock left on its flight's day.
  const local = clock || (move.kind === 'departure' ? flightDay : '');
  if (!local) return null;
  return {
    sequence, status, ...move, country: at?.[3] ?? '', flight: flight?.[1] ?? '', flightDay,
    ...(pieces ? { pieces: { whole: false, count: Number(pieces[1]) } } : {}),
    event: { local_time: local, description: message || status, ...(at ? { location: `${at[2]} (${at[1]})` } : {}), provider_code: status },
  };
}

const instant = (row: Row, local = row.event.local_time): number => {
  const zone = countryTimeZone(row.country);
  return zone ? isoTime(local, zone)?.timestamp ?? Number.NaN : Number.NaN;
};

/**
 * A station abroad can date a flight's arrival with the flight's own day, so that an arrival after midnight stands before
 * the departure the tracker lists it after. It then happened on the next day.
 */
function settleArrivals(rows: Row[]): void {
  const byOrder = [...rows].sort((a, b) => a.sequence - b.sequence);
  byOrder.forEach((row, index) => {
    if (!/^(?:Arrived|Received from flight)$/.test(row.status) || !row.flightDay || !row.event.local_time.startsWith(row.flightDay)) return;
    const departure = byOrder.slice(0, index).reverse().find((before) => before.kind === 'departure' && before.flight === row.flight && before.flightDay === row.flightDay);
    if (!departure || !(instant(row) < instant(departure))) return;
    const next = new Date(Date.parse(`${row.event.local_time}Z`) + 86_400_000).toISOString().slice(0, 19);
    if (instant(row, next) > instant(departure)) row.event.local_time = next;
  });
}

/** Reads the tracker's reply for one waybill. */
export function parseChampTrack(body: string, waybill: string, airline: FreightAeroAirline): CarrierResult {
  const { provider, name } = airline;
  let reply: unknown;
  try { reply = JSON.parse(body); } catch (cause) { throw new SchemaError(provider, `${name} returned invalid tracking JSON`, { cause }); }
  if (!isRecord(reply)) throw new SchemaError(provider, `${name} returned an invalid tracking reply`);
  // "Response contains invalid characters." answers a lookup without the page's session.
  if (reply.success === false) throw new IndeterminateError(provider, `${name} did not run the lookup`);
  if (reply.success !== true || !Array.isArray(reply.trackingList) || reply.trackingList.length !== 1 || !isRecord(reply.trackingList[0])) {
    throw new SchemaError(provider, `${name} returned an invalid tracking reply`);
  }
  const row = reply.trackingList[0];
  if (row.awb !== waybill) throw new IndeterminateError(provider, `${name} answered for another waybill`);
  if (text(row.errorMessage)) {
    if (/^Could not find AWB \d{3}-\d{8}\./.test(text(row.errorMessage))) throw new NotFoundError(provider, `${name} does not hold this waybill`);
    throw new IndeterminateError(provider, `${name} could not look the waybill up`);
  }
  const lists = isRecord(row.segmentList) ? Object.values(row.segmentList) : row.segmentList === null ? [] : null;
  if (!lists || !lists.every((list) => list === null || Array.isArray(list))) throw new SchemaError(provider, `${name} returned an invalid history`);
  const values = lists.flatMap((list) => (list as unknown[] | null) ?? []);
  if (!values.length) throw new NoHistoryError(provider, `${name} lists the waybill without events`, { reason: 'listed' });
  if (values.length > MAX_EVENTS) throw new SchemaError(provider, `${name} returned an invalid history`);

  const rows = values.map((value) => readRow(value, airline)).filter((row) => row !== null);
  if (!rows.length) throw new NoHistoryError(provider, `${name} lists the waybill without dated events`, { reason: 'listed' });
  settleArrivals(rows);
  const total = Number(/^(\d{1,6}) pcs?$/.exec(text(row.pieces, 20))?.[1] ?? 0);
  const weight = Number(/^(\d{1,7}(?:\.\d{1,3})?) Kg$/.exec(text(row.weight, 20))?.[1] ?? 0);
  const destination = station(row.destination)?.[3];
  return {
    ...waybillHistory(rows, total),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    ...(destination ? { destination_country: destination } : {}),
  };
}

/** Opens the airline's page for its session, then asks its lookup for one waybill. */
export async function readChampTrack(
  waybill: string, airline: FreightAeroAirline, environment: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal, timeoutMs: number,
): Promise<CarrierResult> {
  const { provider, name } = airline;
  const deadline = performance.now() + timeoutMs;
  const request = async (url: string, headers: Record<string, string>) => {
    signal.throwIfAborted();
    const left = Math.floor(deadline - performance.now());
    if (left <= 0) throw new BudgetExceededError(provider, timeoutMs);
    const { response, bytes } = await fetchBounded(url, { signal, headers: { 'User-Agent': userAgentOf(environment.userAgent), ...headers } },
      { provider, fetcher: environment.fetcher, timeoutMs: left, maxBytes: MAX_BYTES, allowHttpStatuses: [403] });
    if (response.status === 403) throw new ChallengeError(provider, `${name}'s tracker refused the request`, { status: 403 });
    return { response, body: decodeText(bytes, 'utf-8') };
  };
  const page = await request(champPageUrl(airline), { Accept: 'text/html' });
  if (!page.body.includes('js/non-captcha.js')) {
    if (/js\/[a-z-]*captcha[a-z-]*\.js|recaptcha/i.test(page.body)) throw new ChallengeError(provider, `${name}'s tracker asks for a CAPTCHA`);
    throw new SchemaError(provider, `${name}'s tracker changed its page`);
  }
  const cookie = page.response.headers.getSetCookie().map((header) => /^[\w.-]{1,120}=[^;\s]{1,400}/.exec(header)?.[0]).filter(Boolean).join('; ');
  if (!cookie) throw new TransportError(provider, `${name}'s tracker opened no session`);
  const reply = await request(champLookupUrl(waybill, airline), {
    Accept: 'application/json', Cookie: cookie, Referer: champPageUrl(airline), 'X-Requested-With': 'XMLHttpRequest',
  });
  return parseChampTrack(reply.body, waybill, airline);
}

/** Reads a waybill in the browser service, for an airline whose lookup may ask for a CAPTCHA again. */
type BrowserRead = (waybill: string, signal: AbortSignal, remainingMs: number) => Promise<CarrierResult>;

// The page and its lookup answer within two seconds.
const REQUEST_MS = 12_000;

/** The adapter of an airline whose Track & Trace page CHAMP serves without a CAPTCHA. `browser` takes over if it asks for one. */
export function createChampTrackAdapter(airline: FreightAeroAirline, browser?: (environment: AdapterEnvironment) => BrowserRead): AdapterFactory {
  return (environment) => {
    const read = (waybill: string, signal: AbortSignal, timeoutMs: number) => readChampTrack(waybill, airline, environment, signal, Math.min(REQUEST_MS, timeoutMs));
    const inBrowser = browser && environment.trawl ? browser(environment) : null;
    const track = async (raw: string, context: TrackingContext = {}, fallback = inBrowser): Promise<CarrierResult> => {
      context.signal?.throwIfAborted();
      const waybill = freightAeroWaybill(raw, airline);
      return runSteps({ carrier: airline.provider, recorder: environment.recorder, signal: context.signal,
        budgetMs: context.budgetMs ?? 2 * REQUEST_MS + (fallback ? 80_000 + TRAWL_TRANSPORT_ALLOWANCE_MS : 0) }, [
        { id: 'direct', run: ({ signal, remainingMs }) => read(waybill, signal, firstAttemptMs(remainingMs)) },
        networkRetryStep(({ signal, remainingMs }) => read(waybill, signal, remainingMs)),
        ...(fallback ? [{ id: 'trawl', recovers: (error: unknown) => error instanceof ChallengeError,
          run: ({ signal, remainingMs }: StepContext) => fallback(waybill, signal, remainingMs) }] : []),
      ]);
    };
    return {
      id: airline.provider, recordsSteps: true, steps: ['direct', 'retry', ...(browser ? ['trawl'] : [])],
      track: (input, context) => track(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => track(number, context, null), () => accepted(() => freightAeroWaybill(number, airline))),
    };
  };
}
