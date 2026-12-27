import { BudgetExceededError, ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { pickupHours } from '../../core/result/pickupHours.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { dhlPolandPoint, dhlPolandReceiver, dhlPolandScanStage, dhlPolandWeek } from './status.js';

const PROVIDER = 'DHL eCommerce Poland';
const ENDPOINT = 'https://sprawdz.dhl.com.pl/';
const MAX_BODY = 300_000;
/** The languages the history page words its scans in, as its `lang` names them. */
const PAGE_LANGUAGES = { en: 'en-gb', pl: 'pl-pl' } as const;
export type DhlPolandLanguage = keyof typeof PAGE_LANGUAGES;
// Where the recipient asked the parcel to be left, in the notice's English and Polish.
const SAFE_PLACE = /^(?:According to consignee request the parcel will be delivered to the (safe place)|Odbiorca złożył dyspozycję dot\. doręczenia przesyłki do (bezpiecznego miejsca doręczenia))\.$/i;

/**
 * The planned time of a return's end the page lists before it happens, or null for a scan. The sender is
 * in Poland, so its clock is Poland's.
 */
function plannedReturn(event: CarrierEvent, readAt: number): string | null {
  const end = event.stage === 'returned' ? zonedTime(event.local_time!, "yyyy-MM-dd'T'HH:mm:ss", 'Europe/Warsaw') : null;
  return end && end.timestamp > readAt + CLOCK_SKEW_MS ? end.iso : null;
}

/**
 * The locker or point where the parcel waits, with its opening hours, or was collected, from scans newest first; none once
 * it goes back.
 */
function pickupPoint(events: readonly CarrierEvent[], readAt: number): Pick<CarrierResult, 'pickup_point' | 'pickup_hours'> {
  // A notice moves nothing, so it does not end the wait.
  const stage = events.find((event) => event.stage !== 'pending')?.stage;
  if ((stage !== 'ready_for_pickup' && stage !== 'delivered') || lastMovement(events) !== 'ready_for_pickup') return {};
  const waiting = events.find((event) => event.stage === 'ready_for_pickup')!.description ?? '';
  const point = dhlPolandPoint(waiting);
  // The network's lockers and points are all in Poland.
  const hours = point && stage === 'ready_for_pickup'
    ? pickupHours({ time_zone: 'Europe/Warsaw', read_at: new Date(readAt).toISOString(), week: dhlPolandWeek(waiting) }) : null;
  return { ...(point ? { pickup_point: point } : {}), ...(hours ? { pickup_hours: hours } : {}) };
}

/** Who took the parcel at its newest delivery, from scans newest first; one that took it before it moved on is not told. */
function signerOf(events: readonly CarrierEvent[]): string | undefined {
  const deliveries = sinceLastMove(events.slice(Math.max(0, events.findIndex((event) => event.stage === 'delivered'))))
    .filter((event) => event.stage === 'delivered');
  return deliveries.map((event) => dhlPolandReceiver(event.description!).signer).find(Boolean);
}

/** Facility clocks remain local: international rows do not identify their zone. `readAt` is when the page was read, in milliseconds. */
export function parseDhlPolandHistory(payload: unknown, waybill: string, readAt = Date.now()): CarrierResult {
  if (isRecord(payload) && payload.challenge === true) throw new ChallengeError(PROVIDER);
  if (!/^\d{11}$/.test(waybill) || !isRecord(payload) || payload.number !== waybill
    || !Array.isArray(payload.events) || payload.events.length > 500) {
    throw new SchemaError(PROVIDER, 'DHL Poland returned a different or invalid history');
  }
  const listed = payload.events.map((row: unknown): CarrierEvent => {
    if (!isRecord(row) || typeof row.date !== 'string' || typeof row.time !== 'string'
      || typeof row.location !== 'string' || row.location.length > 200
      || typeof row.description !== 'string' || row.description.length > 500) {
      throw new SchemaError(PROVIDER, 'DHL Poland returned an invalid scan');
    }
    const date = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(paddedDate(row.date)), time = paddedDate(row.time);
    const day = date && calendarDay(Number(date[3]), Number(date[2]), Number(date[1]));
    if (!day || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new SchemaError(PROVIDER, 'DHL Poland returned an invalid scan clock');
    const sentence = clean(row.description, 500);
    const receiver = dhlPolandReceiver(sentence);
    // A sentence that leaves the name blank says nothing more than the delivery.
    const description = (receiver.signer ? sentence : receiver.words)
      // A terminal the page leaves unnamed has an empty slot.
      .replace(/^(The shipment has reached DHL terminal) in \./i, '$1.');
    if (!description) throw new SchemaError(PROVIDER, 'DHL Poland returned an empty scan');
    const stage = dhlPolandScanStage(description);
    const location = clean(row.location, 200);
    return { local_time: `${day}T${time}:00`, description,
      ...(location ? { location } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
  });
  const ahead = listed.flatMap((event) => {
    const time = plannedReturn(event, readAt);
    return time ? [{ event, time }] : [];
  });
  const events = listed.filter((event) => !ahead.some((plan) => plan.event === event));
  if (!events.length) throw new IndeterminateError(PROVIDER, 'DHL Poland returned no scan history');
  const signer = signerOf(events);
  const point = pickupPoint(events, readAt);
  const asked = events.map((event) => SAFE_PLACE.exec(event.description!)).find(Boolean);
  // A parcel at a locker or point was not left where the recipient asked.
  const note = point.pickup_point ? undefined : asked?.[1] ?? asked?.[2];
  return { summary_only: false, events: events.slice(0, 100), last_update_local: events[0]!.local_time,
    ...(signer ? { signed_by: signer } : {}),
    ...point,
    ...(note ? { delivery_note: note } : {}),
    ...(ahead.length ? { written_ahead: ahead.map(({ time }) => time),
      planned_events: plannedEvents(ahead.map(({ event, time }) => plannedEvent({ ...event, time }))) } : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}) };
}

export async function dhlPolandBrowser(trawl: TrawlClient, waybill: string, signal: AbortSignal, remainingMs: number,
  language: DhlPolandLanguage = 'en'): Promise<CarrierResult> {
  const timeoutMs = Math.floor(remainingMs - 2000);
  if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
  // Leave room for the carrier's already-confirmed summary if the service stalls.
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.floor(remainingMs - 500)))]);
  const page = await trawl.scrape({ url: `${ENDPOINT}?sn=${waybill}&lang=${PAGE_LANGUAGES[language]}`, skipHttp: true, maxTier: 3,
    captureResponses: [ENDPOINT], maxTimeout: timeoutMs, settleTimeout: timeoutMs },
  { provider: PROVIDER, timeoutMs, signal: bounded, requireSolved: false, captureWindow: 'last', maxBytes: 4 * MAX_BODY });
  signal.throwIfAborted();
  const responses = page.capturedResponses.filter(row => row.url === ENDPOINT);
  const response = responses.at(-1);
  const status = response?.status ?? page.statusCode;
  if (status === 429) throw new RateLimitedError(PROVIDER);
  if ([401, 403, 428].includes(status)) throw new ChallengeError(PROVIDER);
  if (status >= 400) throw new UpstreamHttpError(PROVIDER, status);
  if (!response) throw new ChallengeError(PROVIDER, 'DHL Poland did not complete browser verification');
  if (responses.length > 10 || response.status !== 200 || response.error || response.truncated || response.base64Encoded || !response.body) {
    throw new TransportError(PROVIDER, 'DHL Poland returned an incomplete browser response');
  }
  if (response.trackingNumberSubmitted !== waybill || Buffer.byteLength(response.body) > MAX_BODY) {
    throw new SchemaError(PROVIDER, 'DHL Poland returned unbound browser history');
  }
  let payload: unknown;
  try { payload = JSON.parse(response.body); } catch { throw new SchemaError(PROVIDER, 'DHL Poland returned invalid browser history'); }
  return parseDhlPolandHistory(payload, waybill);
}
