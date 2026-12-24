import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { furtherAlong } from '../../core/status/progress.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/**
 * A carrier's tenant of Logitude's Cargo Tracking, the public tracker Israeli
 * forwarders run: its service, the tenant id its branding bootstrap resolves,
 * how it takes numbers and how it stages its own wordings.
 */
export interface LogitudeTenant {
  carrier: string;
  provider: string;
  /** The `api/CargoTrackingSearch` service of the tenant's tracker. */
  api: string;
  tenant: string;
  /** The number as the adapter takes it; throws invalid input for others. */
  normalize(raw: string): string;
  /** The key the tracker page sends for the number. */
  searchKey(raw: string): string;
  /** A milestone's or an event's stage, from its code and wordings. */
  stage(code: string | null, ...wordings: string[]): ClassifiedWording | null;
  /** The names of the milestones an event type records a second time, when it does. */
  repeats?(type: string): readonly string[] | undefined;
  /** The forwarder's customer is the shop that sends the parcel. */
  customerSends?: true;
}

// A search reply is a few kilobytes per shipment, a shipment's details under twenty.
export const LOGITUDE_MAX_BYTES = 512 * 1024;

// The key the search gives each shipment, which opens its details.
const SECURITY_KEY = /^[0-9a-f]{32}$/i;
// A wall clock to the minute or second, sometimes with a fraction; the replies give no zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;
const COUNTRY = /^[A-Z]{2}$/;
// Firewall and bot check pages, which could stand in for a reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|captcha|requested URL was rejected|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)/i;
const MAX_SHIPMENTS = 100;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

/** The readers of a tenant's search and shipment replies. */
export function logitudeReader(tenant: LogitudeTenant): { parseSearch(body: string, raw: string): string; parseShipment(body: string, raw: string): CarrierResult } {
  const PROVIDER = tenant.provider;

  function parseJson(body: string, what: string): Record<string, unknown> {
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (cause) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
      throw new SchemaError(PROVIDER, `${PROVIDER} returned a ${what} that is not JSON`, { cause });
    }
    if (!isRecord(data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${what}`);
    return data;
  }

  /** A text field, empty for null. */
  function text(record: Record<string, unknown>, name: string, maxLength = 200): string {
    const value = record[name];
    if (value === null || value === undefined) return '';
    if (typeof value !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${name}`);
    return clean(value, maxLength);
  }

  function flag(record: Record<string, unknown>, name: string): boolean {
    const value = record[name];
    if (value === null || value === undefined) return false;
    if (typeof value !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${name}`);
    return value;
  }

  function list(record: Record<string, unknown>, name: string): unknown[] {
    const value = record[name];
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${name} list`);
    return value;
  }

  /** Whether a shipment carries the house number among its references, whole. */
  function references(shipment: Record<string, unknown>, number: string): boolean {
    return ['House', 'CustomerReference'].some((name) => normalizeTrackingNumber(text(shipment, name, 64)) === number);
  }

  interface Clock { wall: string; time?: string; local_time?: string }

  /**
   * A clock as the replies give it: the tenant's wall clock, kept as such, or an
   * instant when the value states its offset.
   */
  function clockOf(record: Record<string, unknown>, name: string): Clock | null {
    const raw = text(record, name, 40);
    if (!raw) return null;
    const match = CLOCK.exec(raw);
    const wall = match ? `${match[1]}T${match[2]}${match[3] ?? ':00'}` : '';
    // Read in UTC to check the calendar only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
    const parsed = DateTime.fromISO(wall, { zone: 'UTC' });
    if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${name}`);
    }
    if (!match[4]) return { wall, local_time: wall };
    const instant = DateTime.fromISO(`${wall}${match[4]}`, { setZone: true });
    if (!instant.isValid) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${name}`);
    return { wall, time: instant.toISO({ suppressMilliseconds: true }) };
  }

  const clockFields = ({ time, local_time }: Clock): Pick<CarrierEvent, 'time' | 'local_time'> => (time ? { time } : { local_time: local_time! });

  /**
   * The reply of `GetShipments` for a house number: the shipments the search
   * lists, by house and customer references together. Returns the key of the
   * one shipment that carries the whole number. An empty list without a CAPTCHA
   * is the tracker's not found; a CAPTCHA is a challenge; only other shipments,
   * or several, prove nothing.
   */
  function parseSearch(body: string, raw: string): string {
    const number = tenant.normalize(raw);
    const reply = parseJson(body, 'search reply');
    if (flag(reply, 'CaptchaRequired') || flag(reply, 'InvalidCaptcha')) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for its image CAPTCHA`);
    if (typeof reply.CaptchaRequired !== 'boolean' || !Array.isArray(reply.Shipments)) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned a search reply without its shipments`);
    }
    const shipments = reply.Shipments;
    if (!shipments.length) throw new NotFoundError(PROVIDER);
    if (shipments.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized search reply`);
    const keys = new Set<string>();
    for (const shipment of shipments) {
      if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
      if (!references(shipment, number)) continue;
      const key = text(shipment, 'SecurityKey', 64);
      if (!SECURITY_KEY.test(key)) throw new SchemaError(PROVIDER, `${PROVIDER} listed the shipment without a valid key`);
      keys.add(key.toLowerCase());
    }
    if (!keys.size) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed only other shipments for the reference`);
    if (keys.size > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed several shipments under the reference`);
    return [...keys][0]!;
  }

  interface Milestone { code: string; name: string; weight: number; done: boolean; estimation: boolean; date: Clock | null; estimate: Clock | null; staged: ClassifiedWording | null }

  function milestoneOf(row: unknown): Milestone | null {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
    if (flag(row, 'InActive')) return null;
    const code = typeof row.Code === 'number' ? String(row.Code) : text(row, 'Code', 40);
    const local = text(row, 'LocalName', 120);
    const name = text(row, 'Name', 120) || local;
    if (!name) throw new SchemaError(PROVIDER, `${PROVIDER} returned a milestone without its name`);
    // The milestone's place in the list; its id, which has matched it, stands in.
    const weight = [row.Weight, row.Id].find((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (weight === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a milestone without its order`);
    return { code, name, weight, done: flag(row, 'Done'), estimation: flag(row, 'IsEstimation'), date: clockOf(row, 'Date'),
      estimate: clockOf(row, 'EstimationDate'), staged: tenant.stage(null, name, local) };
  }

  interface Scan { wall: string; event: CarrierEvent; noted?: boolean }

  function scanOf(clock: Clock, description: string, code: string, staged: ClassifiedWording | null): Scan {
    return { wall: clock.wall, event: {
      ...clockFields(clock), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } };
  }

  /** An event of the list beside the milestones: its name, its notes in brackets and its type, which stages it with the name. */
  function eventOf(row: unknown): Scan | null {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const description = text(row, 'LocalName', 300);
    const clock = clockOf(row, 'EventDatetime');
    if (!description || !clock) return null;
    const code = text(row, 'EventTypeId', 40);
    const notes = text(row, 'Notes', 300);
    const noted = Boolean(notes) && notes !== description;
    return { ...scanOf(clock, noted ? `${description} (${notes})` : description, code, tenant.stage(code || null, description)), noted };
  }

  /** The locker the parcel is brought to: its name, then its address and town. */
  function lockerOf(shipment: Record<string, unknown>): string {
    const address = [text(shipment, 'LockerAddress'), text(shipment, 'LockerCity', 120)].filter(Boolean).join(', ');
    return [text(shipment, 'LockerName'), address].filter(Boolean).join('\n');
  }

  const day = (clock: Clock | null): string | null => (clock ? (clock.time ?? clock.local_time!).slice(0, 10) : null);

  function weightKg(shipment: Record<string, unknown>): number | null {
    const unit = text(shipment, 'GrossWeightUnitCode', 8).toUpperCase();
    const value = shipment.GrossWeight;
    if ((unit && unit !== 'KG') || typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100_000) return null;
    return Math.round(value * 1000) / 1000;
  }

  /**
   * The reply of `GetShipment` for the key the search gave: the shipment's
   * milestones, the events listed beside them and the shipment itself. Done
   * milestones with a date and the events become the scans, on the tenant's wall
   * clocks; the highest milestone done is the current status. The shipment
   * gives the weight, the destination country, the delivery estimate, the
   * consignee's name and the locker the parcel is brought to. The shipper, the
   * customer and the milestones' generic notes are not read.
   */
  function parseShipment(body: string, raw: string): CarrierResult {
    const number = tenant.normalize(raw);
    const reply = parseJson(body, 'shipment reply');
    const shipment = reply.ShipmentList;
    if (shipment === null) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not open the shipment its search listed`);
    if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its shipment`);
    if (!references(shipment, number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);

    const milestones = list(reply, 'Milestones').map(milestoneOf).filter((milestone): milestone is Milestone => milestone !== null);
    const done = milestones.filter((milestone) => milestone.done);
    const current = done.reduce<Milestone | undefined>((best, milestone) => (!best || milestone.weight > best.weight ? milestone : best), undefined);

    // A step can be both a milestone and an event of the same minute: the milestone tells it, unless the event has notes of its own.
    const reached = new Set(done.flatMap(({ name, date }) => (date ? [JSON.stringify([date.wall.slice(0, 16), name])] : [])));
    const repeated = ({ wall, event, noted }: Scan) => !noted && Boolean(event.provider_code && tenant.repeats?.(event.provider_code)
      ?.some((name) => reached.has(JSON.stringify([wall.slice(0, 16), name]))));
    // The milestones from the highest, then the events in the order served, newest first; one wording at one clock once.
    const rows = [
      ...[...done].sort((left, right) => right.weight - left.weight)
        .flatMap((milestone) => (milestone.date ? [scanOf(milestone.date, milestone.name, milestone.code, milestone.staged)] : [])),
      ...list(reply, 'Events').map(eventOf).filter((scan): scan is Scan => scan !== null && !repeated(scan)),
    ];
    const seen = new Set<string>();
    const scans = rows.filter(({ wall, event }) => {
      const key = JSON.stringify([wall, event.description]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((left, right) => right.wall.localeCompare(left.wall));
    const events = scans.map(({ event }) => event);
    if (!current && !events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a status`, { reason: 'listed' });

    const newest = events[0];
    // The newest staged event names the status when there is no milestone done or when it is further
    // along than the highest one: an early customs release comes before the arrival milestone.
    const staged = events.find((event) => event.stage);
    const ahead = staged && (!current || furtherAlong(current.staged?.stage, staged.stage)) ? staged : undefined;
    const stage = (ahead ? ahead.stage : current?.staged?.stage) as Stage | undefined;
    const stageSource = ahead ? ahead.stage_source : current?.staged?.source;
    const delivered = stage === 'delivered';
    const deliveredAt = delivered && current?.date?.time ? current.date.time : undefined;

    // The shipment's delivery estimate, else the delivery milestone's, until the parcel is delivered.
    const deliveryEstimate = milestones.find((milestone) => !milestone.done && milestone.estimation && milestone.staged?.stage === 'delivered');
    const expected = delivered ? null : day(clockOf(shipment, 'DeliveredEstimationDate')) ?? day(deliveryEstimate?.estimate ?? null);
    const country = text(shipment, 'ToPortCountryCode', 4).toUpperCase();
    const weight = weightKg(shipment);
    const consignee = text(shipment, 'ConsigneeName');
    const locker = lockerOf(shipment);
    const customer = tenant.customerSends ? text(shipment, 'CustomerEnglishName') || text(shipment, 'CustomerLocalName') : '';

    return {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(stage ? { current_stage: stage, current_stage_source: stageSource! } : {}),
      last_status_text: ahead?.description ?? current?.name ?? newest!.description!,
      ...(ahead?.provider_code ? { provider_code: ahead.provider_code } : !ahead && current?.code ? { provider_code: current.code } : {}),
      last_update: newest?.time ?? null,
      ...(newest && !newest.time ? { last_update_local: newest.local_time } : {}),
      expected_delivery: expected,
      ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
      ...(weight ? { weight_kg: weight } : {}),
      ...(COUNTRY.test(country) ? { destination_country: country } : {}),
      ...(/\p{L}/u.test(customer) ? { sender_name: customer } : {}),
      ...(/\p{L}/u.test(consignee) ? { receiver_name: consignee } : {}),
      ...(locker ? { pickup_point: locker } : {}),
      ...(events.length ? {} : { summary_only: true }),
      events: events.slice(0, MAX_EVENTS),
      ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    };
  }

  return { parseSearch, parseShipment };
}

const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;

/** The search the page sends, with its parameters in the page's order and an empty CAPTCHA answer. */
export const logitudeSearchUrl = (tenant: LogitudeTenant, key: string): string =>
  `${tenant.api}/GetShipments?&Tenant=${tenant.tenant}&SearchKey=${encodeURIComponent(key)}&CaptchaCode=&CaptchaKey=`;

/** The details of the shipment a search listed, by its key. */
export const logitudeShipmentUrl = (tenant: LogitudeTenant, securityKey: string): string =>
  `${tenant.api}/GetShipment/?SecurityKey=${encodeURIComponent(securityKey)}&tenant=${tenant.tenant}`;

export class LogitudeTracker {
  private readonly reader: ReturnType<typeof logitudeReader>;

  constructor(private readonly tenant: LogitudeTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.reader = logitudeReader(tenant);
  }

  /** One GET of the service. A 404 or a redirect is a moved service, not a missing parcel; other HTTP errors keep their kinds. */
  private async request(url: string, what: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const provider = this.tenant.provider;
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: LOGITUDE_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
    if (response.status !== 200) throw new TransportError(provider, `${provider}'s ${what} is unavailable`, { status: response.status });
    return decodeText(bytes);
  }

  /** The search, then the details of the one shipment it lists under the whole number. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const search = await this.request(logitudeSearchUrl(this.tenant, this.tenant.searchKey(number)), 'search', signal, left());
    const securityKey = this.reader.parseSearch(search, number);
    signal.throwIfAborted();
    return this.reader.parseShipment(await this.request(logitudeShipmentUrl(this.tenant, securityKey), 'shipment service', signal, left()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = this.tenant.normalize(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  /** Recognition makes the same lookup. */
  recognize(number: string, context: TrackingContext = {}): ReturnType<typeof recognizeFromLookup> {
    return recognizeFromLookup(() => this.fetch(number, context), () => accepted(() => this.tenant.normalize(number)));
  }
}
