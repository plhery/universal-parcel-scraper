/**
 * The public shipment tracking of Hyperion TMS, 3PL Systems' transport management system for
 * freight brokers. Each broker has its own `<tenant>.hyperiontms.com` host, whose
 * `/shipmenttracking` page asks `api/home/tracking` for JSON by load or PRO number. The reply
 * lists one summary per load: its status, its pickup and delivery days and places, and the carrier
 * moving it with that carrier's PRO number. It holds no scans. Each broker keeps its own host and
 * name; this module holds the request and the reader they share.
 */
import { freightCarrierOfScac } from '../../core/catalog/scac.js';
import { type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { hyperionStage } from './status.js';

/** One broker's tenant. */
export interface HyperionTenant {
  /** The catalog id. */
  readonly id: string;
  /** What errors name as their provider. */
  readonly provider: string;
  /** The broker's short name, for messages. */
  readonly name: string;
  /** The tenant's origin: `https://<tenant>.hyperiontms.com`. */
  readonly origin: string;
}

/** The kinds of number the tracking page searches by, as its menu numbers them. */
export const HYPERION_LOAD = 0;
export const HYPERION_PRO = 3;

// A load's summary is under a kilobyte, and the page asks for at most twenty-five numbers at once.
export const HYPERION_MAX_BYTES = 256 * 1024;
const MAX_LOADS = 25;
// A load number is the broker's own, in digits; a PRO number is the carrier's, in letters and digits.
const NUMBER = /^(?=.*\d)[A-Z0-9]{3,30}$/;
const LOAD_NUMBER = /^\d{1,10}$/;
// A PRO number another carrier tracks, as the catalog's hand-offs take one.
const PRO = /^[A-Z0-9]{4,40}$/;
// A day as the reply's dates begin: `10/18/2022 04:16:08`, or `10/20/2022 9:00 AM - 2:00 PM` for an appointment window.
const SLASHED_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s|$)/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)/;
// A place's last two parts: the town, then the state or province with its ZIP or postal code.
const TOWN = /^[A-Z][A-Z .'-]{0,40}$/i;
const STATE = /^([A-Z]{2})(?:\s+[A-Z0-9][A-Z0-9 -]{2,9})?$/i;
// The status date each status names, and the place it happens at; another status keeps neither.
// A completed load is a delivered one the broker has closed.
const DATED: Readonly<Record<string, string>> = {
  delivered: 'deliverStatusDate', completed: 'deliverStatusDate', intransit: 'pickupStatusDate', dispatched: 'dispatchStatusDate',
};
const PLACED: Readonly<Record<string, string>> = {
  delivered: 'deliveryLocation', completed: 'deliveryLocation', unloading: 'deliveryLocation', loading: 'pickupLocation',
};
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|captcha/i;

/** A load or PRO number as the tracking page takes one; anything else is not one. */
export function normalizeHyperionNumber(tenant: HyperionTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.provider, `${tenant.name} tracks load and PRO numbers: three to thirty letters and digits`);
  return number;
}

/** The kinds of number to ask for: a load number first when the number could be one, then a PRO number. */
export function hyperionTypes(number: string): readonly number[] {
  return LOAD_NUMBER.test(number) ? [HYPERION_LOAD, HYPERION_PRO] : [HYPERION_PRO];
}

/** The tracking page's lookup for one number of one kind. */
export function hyperionUrl(tenant: HyperionTenant, type: number, number: string): string {
  return `${tenant.origin}/api/home/tracking?type=${type}&trackingnumbers=${encodeURIComponent(number)}`;
}

/** A status compared without case, spaces or punctuation: `In Transit` is `InTransit`. */
function statusKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, '');
}

/** A number compared as the tracker's own normalization writes it. */
function numberKey(value: string): string {
  return value.toUpperCase().replace(/[\s.-]/g, '');
}

/** A field listing several values, as several carriers' SCACs or PRO numbers: `AACC, RNIN`. */
function listed(value: string): string[] {
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

/** Reads one broker's replies. */
class Reader {
  constructor(private readonly tenant: HyperionTenant) {}

  invalid(message: string): never {
    throw new SchemaError(this.tenant.provider, `${this.tenant.name} ${message}`);
  }

  /** An optional text field; anything but a string or a number is a changed reply. */
  text(row: Record<string, unknown>, key: string, maxLength = 200): string {
    const value = row[key];
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value !== 'string') this.invalid(`returned an invalid ${key}`);
    return clean(value, maxLength);
  }

  /** The loads of a reply: a list of records. */
  loads(payload: unknown): Record<string, unknown>[] {
    if (!Array.isArray(payload)) this.invalid('returned an invalid tracking reply');
    if (payload.length > MAX_LOADS) this.invalid('returned too many loads');
    return payload.map((load: unknown) => {
      if (!isRecord(load)) this.invalid('returned an invalid load');
      return load;
    });
  }

  /** Whether a load is the one asked for: its load number, or one of its PRO numbers. */
  matches(load: Record<string, unknown>, type: number, number: string): boolean {
    if (type === HYPERION_LOAD) return this.text(load, 'clientLoadId', 20) === number;
    return listed(this.text(load, 'proNumber', 200)).some((pro) => numberKey(pro) === number);
  }

  /** The day a date begins with, without its clock: the reply names no zone. Another text dates nothing. */
  dayOf(load: Record<string, unknown>, key: string): string | null {
    const value = this.text(load, key, 60);
    const slashed = SLASHED_DAY.exec(value);
    if (slashed) return calendarDay(Number(slashed[3]), Number(slashed[1]), Number(slashed[2]));
    const iso = ISO_DAY.exec(value);
    return iso ? calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3])) : null;
  }

  /** A place's town and state, without the street or the postal code before them. */
  townOf(load: Record<string, unknown>, key: string): string | null {
    const parts = listed(this.text(load, key, 300));
    if (parts.length < 2) return null;
    const town = parts.at(-2)!;
    const state = STATE.exec(parts.at(-1)!);
    return state && TOWN.test(town) ? `${town}, ${state[1]!.toUpperCase()}` : null;
  }

  /** The address the load is delivered to, as the page shows it: the street, then the town with its state and postal code. */
  recipientOf(load: Record<string, unknown>): Pick<CarrierResult, 'receiver_address'> {
    const parts = listed(clean(load.deliveryLocation, 300));
    if (parts.length < 2 || !TOWN.test(parts.at(-2)!) || !STATE.test(parts.at(-1)!)) return {};
    const street = parts.slice(0, -2).join(', ');
    return { receiver_address: `${street ? `${street}\n` : ''}${parts.at(-2)}, ${parts.at(-1)}` };
  }

  /**
   * The carrier moving the load, by catalog id, and its PRO number. Beside the carrier the reply can
   * list the load's insurer: among several, it is the one whose tracking link holds the PRO number.
   */
  handoffOf(load: Record<string, unknown>): { delivery_carrier: string; delivery_tracking_number: string } | null {
    const carriers = listed(this.text(load, 'carrierScac', 80)).map(freightCarrierOfScac);
    const pros = listed(this.text(load, 'proNumber', 200)).map(numberKey);
    const pro = pros.length === 1 && PRO.test(pros[0]!) ? pros[0]! : null;
    if (!pro) return null;
    if (carriers.length > 1) {
      const linked = parseTrackingInput(clean(load.carrierTrackingURL, 500));
      const holds = linked.source === 'link' && numberKey(linked.trackingNumber) === pro;
      return holds && carriers.includes(linked.carrier) ? { delivery_carrier: linked.carrier, delivery_tracking_number: pro } : null;
    }
    const [carrier] = carriers;
    return carrier ? { delivery_carrier: carrier, delivery_tracking_number: pro } : null;
  }

  /**
   * One load's summary as one status row. The status's own date gives the row its day and the
   * delivery or pickup its town; the delivery's day or window is the estimate until it is delivered.
   */
  read(load: Record<string, unknown>): CarrierResult {
    const status = this.text(load, 'status', 80);
    const handoff = this.handoffOf(load);
    if (!status) {
      throw new NoHistoryError(this.tenant.provider, `${this.tenant.name} gave the load no status`,
        handoff ? { deliveryCarrier: handoff.delivery_carrier, deliveryTrackingNumber: handoff.delivery_tracking_number } : undefined);
    }
    const key = statusKey(status);
    const day = DATED[key] ? this.dayOf(load, DATED[key]) : null;
    const town = PLACED[key] ? this.townOf(load, PLACED[key]) : null;
    const staged = hyperionStage(status);
    const stage = staged?.stage;
    const event: CarrierEvent = {
      ...(day ? { local_time: day } : {}),
      ...(town ? { location: town } : {}),
      description: status,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    const service = clean(load.serviceType, 80);
    const settled = stage === 'delivered' || stage === 'returned' || key === 'canceled';
    return {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
      last_status_text: status,
      last_update: null,
      ...(day ? { last_update_local: day } : {}),
      expected_delivery: settled ? null : this.dayOf(load, 'deliveryDate'),
      ...this.recipientOf(load),
      ...(service ? { service_name: service } : {}),
      ...(handoff ?? {}),
      summary_only: true,
      events: [event],
    };
  }

  /** The load a reply holds for the number, null when it holds none, or an error when it holds several. */
  pick(payload: unknown, type: number, number: string): Record<string, unknown> | null {
    const found = this.loads(payload).filter((load) => this.matches(load, type, number));
    const ids = new Set(found.map((load) => this.text(load, 'clientLoadId', 20)));
    if (ids.size > 1) throw new IndeterminateError(this.tenant.provider, `${this.tenant.name} holds several loads for the number`);
    return found[0] ?? null;
  }
}

/**
 * Reads the replies of `api/home/tracking`, asked for one number by each kind in turn: a list of
 * load summaries, `[]` for a number it holds no load for. A load must name the number asked, as its
 * load number or one of its PRO numbers. Its summary holds `status`, the `isDispatched`,
 * `isIntransit` and `isDelivered` flags, the `dispatchStatusDate`, `pickupStatusDate` and
 * `deliverStatusDate` of those statuses, the pickup's and delivery's `pickupDate`, `deliveryDate`,
 * `pickupLocation` and `deliveryLocation`, the carrier's `carrierName`, `carrierScac` and
 * `proNumber`, sometimes its `carrierTrackingURL`, and the freight's service, pieces, weight and
 * packaging. Dates carry no zone, so only days are kept, and the weight has no unit. The delivery's
 * place is the recipient's address; a row keeps only its town, and of the pickup's nothing else is read.
 */
export function parseHyperion(tenant: HyperionTenant, replies: readonly { type: number; payload: unknown }[], raw: string): CarrierResult {
  const reader = new Reader(tenant);
  const number = normalizeHyperionNumber(tenant, raw);
  let other = false;
  for (const { type, payload } of replies) {
    const load = reader.pick(payload, type, number);
    if (load) return reader.read(load);
    other ||= reader.loads(payload).length > 0;
  }
  // A reply that lists only other loads says nothing about this number.
  if (other) throw new IndeterminateError(tenant.provider, `${tenant.name} answered for other loads`);
  throw new NotFoundError(tenant.provider);
}

function json(tenant: HyperionTenant, body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(tenant.provider, `${tenant.name} answered with a browser check`, { cause });
    throw new SchemaError(tenant.provider, `${tenant.name} returned a reply that is not JSON`, { cause });
  }
}

/** Looks a number up as the tracking page does, by each kind in turn, with one more try after a lookup that fails to connect or hangs. */
export class HyperionTracker {
  constructor(
    private readonly tenant: HyperionTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { tenant } = this;
    const { provider, name } = tenant;
    const number = normalizeHyperionNumber(tenant, raw);
    const ask = async (type: number, signal: AbortSignal, timeoutMs: number): Promise<unknown> => {
      const { response, bytes } = await fetchBounded(hyperionUrl(tenant, type, number), { signal, headers: {
        Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: HYPERION_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      if (REDIRECTS.includes(response.status)) throw new TransportError(provider, `${name} redirected its tracking lookup`);
      // The page reads a number without a load from an empty list; a 404 is a moved route.
      if (response.status === 404 || response.status === 410) throw new TransportError(provider, `${name} tracking lookup is unavailable`);
      return json(tenant, decodeText(bytes));
    };
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = Date.now();
      const types = hyperionTypes(number);
      const replies: { type: number; payload: unknown }[] = [];
      for (const [index, type] of types.entries()) {
        // Each kind gets an even share of what is left, so the last one is still asked.
        const left = timeoutMs - (Date.now() - started);
        const payload = await ask(type, signal, left / (types.length - index));
        replies.push({ type, payload });
        if (new Reader(tenant).pick(payload, type, number)) break;
      }
      return parseHyperion(tenant, replies, number);
    };
    // The first try gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: tenant.id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A broker's adapter on its Hyperion TMS tenant: `direct`, then `retry`. */
export const hyperionAdapter = (tenant: HyperionTenant): AdapterFactory => (environment) => {
  const tracker = new HyperionTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.id, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
