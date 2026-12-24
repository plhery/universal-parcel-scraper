/**
 * Pickupp's public order lookup, `gateway.{region}.pickupp.io/v2/public/backbone/order/`, which each
 * region's merchant portal tracking page asks without a key and reads as `data.order`. Pickupp Hong Kong
 * (`pickupp`) and Pickupp Singapore (`pickupp-sg`) run the same portal script and gateway, each on its own
 * host. The order names its Pickupp number among `reference_numbers` (`{ key: 'PICKUPP', value }`) and
 * lists its timeline in `old_order_timeline`, each entry an `action` code with its `time`, a `subject`
 * and an `object`. An order the gateway does not hold gets HTTP 400 with error type 020023, "Order ID
 * not found".
 *
 * The order also carries its pick-up and drop-off waypoints with their contacts, addresses and
 * coordinates, and the courier assigned: the drop-off's contact and address and the courier's name are read.
 */
import type { TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import type { PickuppAction } from './vocabulary.js';

/** One Pickupp region: its carrier, gateway, portal and timeline vocabulary. */
export interface PickuppRegion {
  readonly carrier: string;
  readonly provider: string;
  /** The region code that ends its order numbers. */
  readonly suffix: string;
  readonly timezone: string;
  /** The gateway's public order lookup. */
  readonly order: string;
  /** The merchant portal, whose origin the gateway expects. */
  readonly portal: string;
  /** A timeline action's label and stage; an action the portal does not label has none. */
  readonly action: (code: string) => PickuppAction | undefined;
}

// An order with its waypoints and a long timeline is a few kilobytes.
export const PICKUPP_MAX_BYTES = 512 * 1024;

const NUMBER = /^PU\d{12}([A-Z]{2})$/;
const NOT_FOUND = '020023';
const ACTION = /^[a-z][a-z_]{0,40}$/;
const MAX_EVENTS = 300;
const CHALLENGE = /<html|cf-turnstile|captcha|Request blocked|Access Denied/i;
const MOVED = [301, 302, 303, 307, 308, 404];
const DEFAULT_BUDGET_MS = 20_000;

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A region's order number: PU, twelve digits and the region code. */
export function normalizePickuppOrderNumber(raw: string, region: PickuppRegion): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s.-]+/g, '').toUpperCase() : '';
  if (NUMBER.exec(number)?.[1] !== region.suffix) {
    throw new InvalidInputError(region.provider, `${region.provider} order numbers are PU, twelve digits and ${region.suffix}`);
  }
  return number;
}

/** The lookup of one order number, as the portal makes it. */
export function pickuppOrderUrl(region: PickuppRegion, number: string): string {
  return `${region.order}?${new URLSearchParams({ order_number: number, source: 'MP' })}`;
}

function readJson(text: string, region: PickuppRegion): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(region.provider, `${region.provider} answered with a browser check`);
    throw new SchemaError(region.provider, `${region.provider} returned an invalid reply`);
  }
}

/** The Pickupp number among the order's references, or null when it names none. */
function pickuppNumber(order: Json, region: PickuppRegion): string | null {
  const references = order.reference_numbers;
  if (!Array.isArray(references)) throw new SchemaError(region.provider, `${region.provider} returned an order without its references`);
  const own = references.filter((reference): reference is Json => record(reference) && reference.key === 'PICKUPP');
  if (own.length > 1) throw new SchemaError(region.provider, `${region.provider} returned an order with two Pickupp numbers`);
  const value = own[0]?.value;
  return typeof value === 'string' && value ? value : null;
}

function readEvent(entry: unknown, index: number, region: PickuppRegion): { index: number; at: number; stage?: Stage; event: CarrierEvent } {
  if (!record(entry) || typeof entry.action !== 'string' || !ACTION.test(entry.action)) {
    throw new SchemaError(region.provider, `${region.provider} returned an invalid timeline entry`);
  }
  const time = explicitOffsetTime(entry.time);
  if (!time) throw new SchemaError(region.provider, `${region.provider} returned an invalid timeline entry`);
  // The portal shows a courier's pick-up attempt that names no place as a pending pick-up.
  const pending = entry.action === 'pickup_attempt' && entry.subject === 'agent' && entry.object_id === '';
  const action = region.action(pending ? 'pending_pickup' : entry.action);
  return { index, at: time.timestamp, ...(action ? { stage: action.stage } : {}), event: {
    time: time.iso,
    description: action?.label ?? clean(entry.action, 40),
    provider_code: entry.action,
    ...(action ? { stage: action.stage, stage_source: 'carrier_map' } : {}),
  } };
}

const named = (value: unknown): string => {
  const text = clean(value, 160);
  return /[\p{L}\p{N}]/u.test(text) ? text : '';
};

/** Who the order goes to and where, by its drop-off waypoint; contacts' telephones and the pick-up's stay out. */
function recipient(order: Json): Partial<CarrierResult> {
  const stops = Array.isArray(order.waypoints) ? order.waypoints.filter((stop): stop is Json => record(stop) && stop.type === 'DROPOFF') : [];
  // An order with several drop-offs names several recipients.
  if (stops.length !== 1) return {};
  const name = named(stops[0]!.contact_name);
  const address = [named(stops[0]!.address_line_1), named(stops[0]!.city)].filter(Boolean).join('\n');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** The courier the newest assignment names. */
function courier(timeline: readonly { index: number }[], rows: readonly unknown[]): string {
  for (const { index } of timeline) {
    const row = rows[index];
    if (record(row) && row.action === 'assign' && row.object === 'agent' && named(row.object_name)) return named(row.object_name);
  }
  return '';
}

/** The gateway's reply for one order number, with its HTTP status. */
export function parsePickuppOrder(text: string, raw: string, region: PickuppRegion, status = 200): CarrierResult {
  const { provider } = region;
  const number = normalizePickuppOrderNumber(raw, region);
  const body = readJson(text, region);
  if (!record(body) || !record(body.meta)) throw new SchemaError(provider, `${provider} returned an unexpected reply`);
  if (status === 400) {
    if (body.meta.code === 400 && body.meta.error_type === NOT_FOUND) throw new NotFoundError(provider, `${provider} does not hold this order`);
    throw new TransportError(provider, `${provider} refused the request`, { status });
  }
  if (status !== 200 || body.meta.code !== 200) throw new SchemaError(provider, `${provider} returned an unexpected reply`);
  const order = record(body.data) ? body.data.order : null;
  if (!record(order)) throw new SchemaError(provider, `${provider} returned a reply without an order`);
  const shown = pickuppNumber(order, region);
  if (!shown) throw new SchemaError(provider, `${provider} returned an order without the number asked`);
  if (shown.toUpperCase() !== number) throw new IndeterminateError(provider, `${provider} answered for another order`);

  const timeline = order.old_order_timeline;
  if (!Array.isArray(timeline) || timeline.length > MAX_EVENTS) throw new SchemaError(provider, `${provider} returned an order without its timeline`);
  // Newest first; entries of one instant keep the later entry first.
  const entries = timeline.map((entry, index) => readEvent(entry, index, region))
    .sort((left, right) => right.at - left.at || right.index - left.index);
  const events = entries.map(({ event }) => event);
  const current = entries.find((entry) => entry.stage)?.stage;
  const newest = events[0];
  const agent = courier(entries, timeline);
  return {
    // An order lists its creation first; one without any entry yet is read as pending.
    status: current ? languageStageStatus(current) : 'pending',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest?.description ?? null,
    last_update: newest?.time ?? null,
    expected_delivery: null,
    timezone: region.timezone,
    ...recipient(order),
    ...(agent ? { courier_name: agent } : {}),
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}

/** One region's order lookup: the read, sent once more after a network failure. */
export class PickuppTracker {
  constructor(
    private readonly region: PickuppRegion,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider, portal } = this.region;
    const { response, bytes } = await fetchBounded(pickuppOrderUrl(this.region, number), { method: 'GET', signal, headers: {
      Accept: 'application/json', Origin: portal, Referer: `${portal}/`, 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: PICKUPP_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...MOVED, 400] });
    // An unknown order is the gateway's HTTP 400 with its error type; a redirect or a 404 is a moved route.
    if (response.status !== 200 && response.status !== 400) throw new TransportError(provider, `${provider} order lookup moved`, { status: response.status });
    return parsePickuppOrder(decodeText(bytes), number, this.region, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePickuppOrderNumber(raw, this.region);
    // A read that fails to reach the gateway, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: this.region.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}
