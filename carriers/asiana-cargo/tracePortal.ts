import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import type { TrackingContext } from '../../core/adapter/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { tracePortalStage, tracePortalWording } from './status.js';

/**
 * The cargo portal Asiana Airlines built for its air waybills, which AirZeta runs too since it took
 * over Asiana's freighters: each airline on its own host, with its own records.
 */
export interface TracePortal {
  /** The catalog id, which names the portal in errors. */
  provider: string;
  name: string;
  /** The portal's origin, such as `https://www.asianacargo.com`. */
  origin: string;
  /** The airline's waybill prefix, which the trace form fills in. */
  prefix: string;
}

// A waybill's reply is a few kilobytes; its history rows and flights stay well under this.
export const TRACE_PORTAL_MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 20;
const MAX_ROWS = 300;
const CODE = /^[A-Z]{3}$/;
const AIRPORT = /^[A-Z]{3}$/;
// The history's UTC column as the page reads it: "03-Dec-2026 14:05", maybe with seconds.
const UTC_CLOCK = /^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2})(?::\d{2})?$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// The stages that hold only at the waybill's destination; elsewhere the freight is still on its way.
const ARRIVAL_STAGES = new Set<Stage>(['ready_for_pickup', 'delivered']);
const REDIRECTS = [301, 302, 303, 307, 308];
const CHALLENGE = /captcha|challenge|access denied|request blocked|just a moment|attention required/i;

/**
 * The airline's prefix, then an eight-digit serial ending in its first seven digits' remainder by
 * seven; the serial alone is read as the airline's. Returns the prefix and serial joined.
 */
export function normalizeTraceWaybill(portal: TracePortal, raw: string): string {
  const trimmed = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  const digits = /^[\d\s-]+$/.test(trimmed) ? trimmed.replace(/[\s-]/g, '') : '';
  const prefix = digits.length === 11 ? digits.slice(0, 3) : portal.prefix;
  const serial = digits.length === 11 ? digits.slice(3) : digits;
  if (prefix !== portal.prefix || !/^\d{8}$/.test(serial) || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(portal.provider, `Enter a ${portal.name} air waybill: ${portal.prefix}, then eight digits`);
  }
  return prefix + serial;
}

const invalid = (portal: TracePortal, message: string): never => { throw new SchemaError(portal.provider, `${portal.name} ${message}`); };

function text(portal: TracePortal, value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? clean(value, max) : invalid(portal, 'returned an invalid field');
}

function count(portal: TracePortal, value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : invalid(portal, 'returned an invalid piece count');
}

function utcInstant(value: string): { at: number; iso: string } | undefined {
  const [, day, month, year, hour, minute] = UTC_CLOCK.exec(value) ?? [];
  const index = MONTHS.indexOf(month?.toLowerCase() ?? '');
  if (!day || index < 0) return undefined;
  const at = Date.UTC(Number(year), index, Number(day), Number(hour), Number(minute));
  const date = new Date(at);
  // A day the month does not have rolls over in Date.UTC; it is not a clock.
  if (date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59) return undefined;
  return { at, iso: date.toISOString().replace(/\.000Z$/, 'Z') };
}

interface Row { at: number; index: number; code: string; pieces: number | null; airport: string; consignee: string; event: CarrierEvent & { time: string; description: string } }

function rowOf(portal: TracePortal, value: unknown, places: ReadonlyMap<string, string>, total: number | null, index: number): Row {
  if (!isRecord(value)) return invalid(portal, 'returned an invalid history row');
  const code = typeof value.eventCode === 'string' ? value.eventCode.trim().toUpperCase() : '';
  const airport = typeof value.airportCode === 'string' ? value.airportCode.trim().toUpperCase() : '';
  const clock = utcInstant(text(portal, value.eventDateUTC, 40));
  if (!CODE.test(code) || !AIRPORT.test(airport) || !clock) return invalid(portal, 'returned an invalid history row');
  const message = text(portal, value.eventMessage, 200);
  const flight = `${text(portal, value.flightCarrierCode, 3)}${text(portal, value.flightNumber, 8)}`;
  const pieces = count(portal, value.pieces);
  const part = pieces !== null && total !== null && pieces > 0 && pieces < total ? ` (${pieces} of ${total} pieces)` : '';
  const description = `${message || tracePortalWording(code) || code}${flight ? ` on ${flight}` : ''}${part}`;
  const stage = tracePortalStage(code);
  return {
    at: clock.at, index, code, pieces, airport, consignee: cleanScalar(value.consigneeName, 120),
    event: { time: clock.iso, description, location: places.get(airport) ?? airport, provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' as const } : {}) },
  };
}

function itemOf(portal: TracePortal, payload: unknown, waybill: string): Record<string, unknown> {
  if (!isRecord(payload) || typeof payload.success !== 'boolean') return invalid(portal, 'returned an unreadable reply');
  if (!payload.success) throw new IndeterminateError(portal.provider, `${portal.name} did not answer the waybill trace`);
  const { data } = payload;
  if (data === null || data === undefined || (Array.isArray(data) && data.length === 0)) {
    throw new NotFoundError(portal.provider, `${portal.name} has no shipment under this air waybill`);
  }
  if (!Array.isArray(data) || data.length > MAX_ITEMS) return invalid(portal, 'returned an unreadable reply');
  const items = data.filter((item) => isRecord(item) && (item.awbNumber === waybill
    || (isRecord(item.shipmentSummaryVo) && `${String(item.shipmentSummaryVo.shipmentPrefix)}${String(item.shipmentSummaryVo.masterDocumentNumber)}` === waybill)));
  if (items.length !== 1) throw new IndeterminateError(portal.provider, `${portal.name} answered for another air waybill`);
  return items[0] as Record<string, unknown>;
}

/**
 * Reads the reply of `POST /tracking/searchTraceAirWaybillResult.do` for one waybill. A waybill the
 * airline does not hold comes back without an item. The history's rows carry an event code, the
 * station and a UTC clock; the station's own clock is left out, its format unpublished. The newest
 * row that names the consignee gives the recipient. Shipper, goods, weights and the planned flights
 * stay behind.
 */
export function parseTracePortal(portal: TracePortal, payload: unknown, waybill: string): CarrierResult {
  const item = itemOf(portal, payload, waybill);
  const summary = item.shipmentSummaryVo;
  if (!isRecord(summary)) return invalid(portal, 'returned an invalid shipment summary');
  const origin = text(portal, summary.origin, 10), destination = text(portal, summary.destination, 10);
  if ((origin && !AIRPORT.test(origin)) || (destination && !AIRPORT.test(destination))) return invalid(portal, 'returned an invalid route');
  const places = new Map<string, string>();
  for (const [airport, name] of [[origin, summary.originName], [destination, summary.destinationName]] as const) {
    const city = text(portal, name, 80);
    if (airport && city) places.set(airport, `${city} (${airport})`);
  }
  const total = count(portal, summary.statedPieces);
  const history = item.trackingHistoryVoList;
  if (history !== null && history !== undefined && (!Array.isArray(history) || history.length > MAX_ROWS)) {
    return invalid(portal, 'returned an invalid history');
  }
  const rows = ((history ?? []) as unknown[]).map((value, index) => rowOf(portal, value, places, total, index));
  for (const row of rows) {
    // A notice, documents handed over or a delivery away from the destination is a step on the way.
    if (destination && row.airport !== destination && ARRIVAL_STAGES.has(row.event.stage as Stage)) row.event.stage = 'in_transit';
  }
  const seen = new Set<string>();
  // Newest first by instant; rows the portal dates alike keep the order it lists them in.
  const done = rows.sort((a, b) => b.at - a.at || b.index - a.index).filter((row) => {
    const key = JSON.stringify([row.at, row.code, row.airport, row.event.description]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
  if (done.length === 0) throw new NoHistoryError(portal.provider, `${portal.name} lists the air waybill without events`, { reason: 'listed' });

  // A waybill delivered in parts is delivered once its delivered pieces reach its total; until then its latest other stage leads.
  const deliveries = done.filter((row) => row.event.stage === 'delivered');
  const whole = deliveries.some((row) => row.pieces === null || total === null || row.pieces >= total)
    || (total !== null && deliveries.reduce((sum, row) => sum + (row.pieces ?? 0), 0) >= total);
  const staged = done.filter((row) => row.event.stage);
  const current = (whole ? staged[0] : staged.find((row) => row.event.stage !== 'delivered') ?? staged[0])?.event.stage as Stage | undefined;
  const newest = done[0]!.event;
  const consignee = done.find((row) => row.consignee)?.consignee;
  return {
    status: current ? languageStageStatus(current) : 'unknown',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description,
    last_update: newest.time,
    expected_delivery: null,
    ...(consignee ? { receiver_name: consignee } : {}),
    events: done.map((row) => row.event),
  };
}

/** The trace the portal's page asks: the form's prefix and serial, without a session or token. */
export const traceUrl = (portal: TracePortal): string => `${portal.origin}/tracking/searchTraceAirWaybillResult.do`;
/** The page whose form the trace answers. */
export const tracePage = (portal: TracePortal): string => `${portal.origin}/tracking/viewTraceAirWaybill.do`;

export class TracePortalTracker {
  constructor(private readonly portal: TracePortal,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(waybill: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { portal } = this;
    const body = new URLSearchParams({ prefix: waybill.slice(0, 3), awbNumber: waybill.slice(3) }).toString();
    const { response, bytes } = await fetchBounded(traceUrl(portal), { method: 'POST', signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Origin: portal.origin, Referer: tracePage(portal), 'User-Agent': userAgentOf(this.options.userAgent),
    }, body }, { provider: portal.provider, timeoutMs, maxBytes: TRACE_PORTAL_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 403, 404, 405, 429] });
    const reply = decodeText(bytes);
    if (response.status === 429) throw new RateLimitedError(portal.provider);
    if (response.status === 403) {
      throw new ChallengeError(portal.provider, CHALLENGE.test(reply.slice(0, 20_000)) ? `${portal.name} answered with a verification page`
        : `${portal.name} refused the waybill trace`, { status: 403 });
    }
    // A redirect, to a login page or elsewhere, is a moved trace, not a missing shipment.
    if (response.status !== 200) throw new TransportError(portal.provider, `${portal.name} waybill trace is unavailable`, { status: response.status });
    if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      if (CHALLENGE.test(reply.slice(0, 20_000))) throw new ChallengeError(portal.provider, `${portal.name} answered with a verification page`);
      throw new SchemaError(portal.provider, `${portal.name} answered with a page instead of its waybill trace`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(reply);
    } catch (cause) {
      throw new SchemaError(portal.provider, `${portal.name} returned a reply that is not JSON`, { cause });
    }
    return parseTracePortal(portal, payload, waybill);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const waybill = normalizeTraceWaybill(this.portal, raw);
    // A read that fails to reach the portal, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: this.portal.provider, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(waybill, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(waybill, signal, remainingMs)),
    ]);
  }
}
