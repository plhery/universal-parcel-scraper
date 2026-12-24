/**
 * The shipment tracking service behind the tracking widget that LTL carriers embed from their own
 * `trackingprod.<domain>` host: Best Overnite Express and JTS Express load the same widget bundle,
 * which asks `api/Tracking/GetTrackingDetails` there. A POST with the PRO number answers JSON: the
 * PRO number, the parties, the status line and the scans, oldest first. Each carrier keeps its own
 * address, name and status map; this module holds the request and the reader they share.
 */
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, firstOccurrence } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** One carrier's tracking service. */
export interface TrackingprodTenant {
  /** The catalog id. */
  readonly id: string;
  /** What errors name as their provider. */
  readonly provider: string;
  /** The carrier's short name, for messages. */
  readonly name: string;
  /** The lookup's address on the carrier's `trackingprod` host. */
  readonly api: string;
  /** A scan's stage by its wording, or null. */
  readonly stage: (wording: string) => ClassifiedWording | null;
}

// A shipment with its parties and a dozen scans is under two kilobytes.
export const TRACKINGPROD_MAX_BYTES = 256 * 1024;
// A PRO number: eight digits as the classic trace printed it, or nine with the leading zero the service gives it.
const NUMBER = /^\d{8,9}$/;
const PRO_LENGTH = 9;
// The service's answer for a number without a shipment. It echoes a number of PRO form, and none for another form.
const NO_SHIPMENT = 'BADPRONBR';
// A scan's day and clock as the reply writes them: `Apr 06 2026` and `16:00`.
const DAY = /^([A-Z][a-z]{2}) (\d{2}) (\d{4})$/;
const CLOCK = /^(\d{2}):(\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A day as the reply's other dates write it: `04/11/2026`.
const SLASHED_DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
// A delivery receipt's row, whose place is who signed for the freight.
const DELIVERY_ROW = /^DELIVERED\b/i;
// A terminal's town in letters and spaces, with its state as JTS Express writes it: `CARSON, CA.`.
const TOWN = /^[A-Z]+(?: [A-Z]+)*(?:, [A-Z]{2}\.?)?$/i;
// The pickup's own row gives the classic trace's signature column, `PICK UP`, as its place.
const NOT_A_PLACE = /^PICK ?UP$/i;
// The status line the page shows for a shipment without scans, when it was delivered.
const DELIVERED_STATUS = /^Delivered on (\d{1,2})\/(\d{1,2})\/(\d{4}) at (\d{1,2}:\d{2})\b/i;
// States on Pacific time throughout. Oregon and Nevada each keep a corner on Mountain time.
const PACIFIC_STATES = new Set(['CA', 'WA']);
const PACIFIC = 'America/Los_Angeles';
const MAX_ROWS = 500;
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required|captcha/i;

/**
 * A PRO number in the nine digits the service gives it; anything else is not one it takes.
 * The service pads a shorter number with zeros and answers for whichever PRO that makes, so
 * only whole PRO numbers are sent.
 */
export function normalizeTrackingprodNumber(tenant: TrackingprodTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.provider, `${tenant.name} PRO numbers are eight or nine digits`);
  return number.padStart(PRO_LENGTH, '0');
}

/** Names compared without case, spaces or punctuation: `B. Sample` is `B.SAMPLE`. */
function nameKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

interface Clock {
  time?: string;
  local_time?: string;
}

/** A day as the scans write it, `Apr 06 2026`, or null. */
function spelledDay(value: string): string | null {
  const day = DAY.exec(paddedDate(value));
  const month = day ? MONTHS.indexOf(day[1]!) + 1 : 0;
  return day && month ? calendarDay(Number(day[3]), month, Number(day[2])) : null;
}

/** Reads one carrier's replies. */
class Reader {
  constructor(private readonly tenant: TrackingprodTenant) {}

  invalid(message: string): never {
    throw new SchemaError(this.tenant.provider, `${this.tenant.name} ${message}`);
  }

  /** An optional record: absent is empty, anything but an object is a changed reply. */
  record(row: Record<string, unknown>, key: string): Record<string, unknown> {
    const value = row[key];
    if (value === null || value === undefined) return {};
    if (!isRecord(value)) this.invalid(`returned an invalid ${key}`);
    return value;
  }

  /** An optional text field; anything but a string is a changed reply. */
  text(row: Record<string, unknown>, key: string, maxLength = 200): string {
    const value = row[key];
    if (value === null || value === undefined) return '';
    if (typeof value !== 'string') this.invalid(`returned an invalid ${key}`);
    return clean(value, maxLength);
  }

  /**
   * The zone the scans' clocks are read in. The reply gives clocks without a zone and places
   * without a state, so the clocks are read in Pacific time only when the shipper and the
   * consignee are both in a state that keeps it throughout, where the carriers' zone and every
   * place's agree. Elsewhere, such as Arizona or Nevada, they stay wall clocks.
   */
  zoneOf(payload: Record<string, unknown>): string | null {
    const shipper = this.text(this.record(payload, 'objShipper'), 'state', 8).toUpperCase();
    const consignee = this.text(this.record(payload, 'objConsignee'), 'state', 8).toUpperCase();
    return PACIFIC_STATES.has(shipper) && PACIFIC_STATES.has(consignee) ? PACIFIC : null;
  }

  /** A clock on `day`: an instant in the zone when there is one, else a wall clock. Midnight, as on pickups, is a day without a time. */
  clockOn(day: string, raw: string, zone: string | null): Clock {
    const value = paddedDate(raw);
    if (!value || value === '00:00') return { local_time: day };
    const clock = CLOCK.exec(value);
    if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59) this.invalid('returned an invalid time');
    const wall = `${day}T${clock[1]}:${clock[2]}:00`;
    if (!zone) return { local_time: wall };
    return { time: firstOccurrence(DateTime.fromISO(wall, { zone })).toISO({ suppressMilliseconds: true })! };
  }

  /**
   * One row of `collHistories`: its `date`, `time`, `description` and `location`. The location
   * is the terminal's town on most rows and who signed on a delivery's, so it is kept only as a
   * town that names nobody the reply names.
   */
  projectRow(row: unknown, zone: string | null, names: ReadonlySet<string>): CarrierEvent {
    if (!isRecord(row)) this.invalid('returned an invalid scan');
    const description = this.text(row, 'description', 160);
    if (!description) this.invalid('returned a scan without its status');
    const day = spelledDay(this.text(row, 'date', 20));
    if (!day) this.invalid('returned a scan without a valid day');
    const clock = this.clockOn(day, this.text(row, 'time', 10), zone);
    const place = this.text(row, 'location', 80);
    const kept = place && !DELIVERY_ROW.test(description) && TOWN.test(place) && !NOT_A_PLACE.test(place)
      && !names.has(nameKey(place));
    const staged = this.tenant.stage(description);
    return {
      ...clock,
      ...(kept ? { location: place.toUpperCase() } : {}),
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
  }

  /** A day of the reply's own dates, or null when it gives none. */
  dayOf(payload: Record<string, unknown>, key: string): string | null {
    const value = this.text(payload, key, 20);
    if (!value) return null;
    const slashed = SLASHED_DAY.exec(paddedDate(value));
    const day = slashed ? calendarDay(Number(slashed[3]), Number(slashed[1]), Number(slashed[2])) : spelledDay(value);
    if (!day) this.invalid(`returned an invalid ${key}`);
    return day;
  }

  /** The consignee's name and address, the street on its own lines, then the town, state and ZIP. */
  consigneeOf(payload: Record<string, unknown>): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
    const party = this.record(payload, 'objConsignee');
    const name = this.text(party, 'name', 120);
    const town = [this.text(party, 'city', 80), this.text(party, 'state', 8)].filter(Boolean).join(', ');
    const lines = [this.text(party, 'addresS1', 120), this.text(party, 'addresS2', 120),
      [town, this.text(party, 'zip', 12)].filter(Boolean).join(' ')].filter(Boolean);
    return { ...(name ? { receiver_name: name } : {}), ...(lines.length ? { receiver_address: lines.join('\n') } : {}) };
  }

  /** The shipper's name, unless the carrier itself is the shipper or the consignee ships to themselves. */
  shipperOf(payload: Record<string, unknown>): Pick<CarrierResult, 'sender_name'> {
    const shipper = this.text(this.record(payload, 'objShipper'), 'name', 120);
    const consignee = this.text(this.record(payload, 'objConsignee'), 'name', 120);
    const known = [this.tenant.provider, this.tenant.name, consignee].some((name) => nameKey(name) === nameKey(shipper));
    return shipper && !known ? { sender_name: shipper } : {};
  }

  /** Who signed for a delivered shipment, as the reply names them. */
  signerOf(payload: Record<string, unknown>): Pick<CarrierResult, 'signed_by'> {
    const signer = this.text(payload, 'signedBy', 120);
    return signer ? { signed_by: signer } : {};
  }

  /**
   * The answer for a shipment without scans: the page then shows only its status line. A
   * delivery's names the day and time and who signed. Any other line says nothing to stage.
   */
  summaryOf(payload: Record<string, unknown>, zone: string | null): CarrierResult {
    const delivered = DELIVERED_STATUS.exec(this.text(payload, 'status', 300));
    const day = delivered ? calendarDay(Number(delivered[3]), Number(delivered[1]), Number(delivered[2])) : null;
    if (!delivered || !day) throw new NoHistoryError(this.tenant.provider);
    const clock = this.clockOn(day, delivered[4]!, zone);
    return {
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: clock.time ?? null,
      ...(clock.local_time ? { last_update_local: clock.local_time } : {}),
      expected_delivery: null,
      ...(clock.time ? { delivered_at: clock.time } : {}),
      ...this.shipperOf(payload),
      ...this.consigneeOf(payload),
      ...this.signerOf(payload),
      summary_only: true, events: [],
    };
  }

  parse(payload: unknown, raw: string): CarrierResult {
    const { provider, name } = this.tenant;
    const number = normalizeTrackingprodNumber(this.tenant, raw);
    if (!isRecord(payload) || typeof payload.errorCode !== 'string' || typeof payload.proNum !== 'string') {
      this.invalid('returned an invalid tracking reply');
    }
    const error = clean(payload.errorCode, 40);
    const found = clean(payload.proNum, 40);
    if (error.toUpperCase() === NO_SHIPMENT) {
      if (found === number) throw new NotFoundError(provider);
      // The service names no number when it refuses one's form, which a whole PRO number never is.
      if (!found) this.invalid('refused the PRO number');
      throw new IndeterminateError(provider, `${name} answered for another number`);
    }
    if (error) this.invalid('answered with an unknown error');
    if (found !== number) throw new IndeterminateError(provider, `${name} answered for another shipment`);

    const rows = payload.collHistories ?? [];
    if (!Array.isArray(rows)) this.invalid('returned an invalid history');
    if (rows.length > MAX_ROWS) this.invalid('returned an oversized history');
    const zone = this.zoneOf(payload);
    const names = new Set([this.text(payload, 'signedBy', 120), this.text(this.record(payload, 'objShipper'), 'name', 120),
      this.text(this.record(payload, 'objConsignee'), 'name', 120)].map(nameKey).filter(Boolean));
    const seen = new Set<string>();
    const events: CarrierEvent[] = [];
    // Newest first; the reply lists the oldest first, as the page reverses it.
    for (const event of rows.map((row: unknown) => this.projectRow(row, zone, names)).reverse()) {
      const key = JSON.stringify([event.time ?? event.local_time, event.description, event.location ?? '']);
      if (seen.has(key)) continue;
      seen.add(key);
      events.push(event);
    }
    if (!events.length) return this.summaryOf(payload, zone);

    // A delivery ends the shipment, and a scan recorded after it moves nothing; otherwise the newest staged scan decides.
    const newest = events[0]!;
    const delivery = events.find((event) => event.stage === 'delivered');
    const staged = delivery ?? events.find((event) => event.stage);
    const stage = staged?.stage as Stage | undefined;
    const settled = stage === 'delivered' || stage === 'returned';
    const estimate = this.dayOf(payload, 'estDeliveryDate');
    return {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(staged && stage ? { current_stage: stage, current_stage_source: staged.stage_source! } : {}),
      last_status_text: newest.description!,
      last_update: newest.time ?? null,
      ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
      expected_delivery: settled ? null : estimate,
      ...(delivery?.time ? { delivered_at: delivery.time } : {}),
      ...this.shipperOf(payload),
      ...this.consigneeOf(payload),
      ...(stage === 'delivered' ? this.signerOf(payload) : {}),
      events,
    };
  }
}

/**
 * The reply of `api/Tracking/GetTrackingDetails` for one PRO number:
 * `{"proNum":…,"errorCode":…,"collHistories":[…],"objShipper":{…},"objConsignee":{…},…}`.
 * A number without a shipment comes back with the error `BADPRONBR` and the number asked. A
 * shipment must name the PRO number asked in `proNum`. Its scans come oldest first. The reply
 * also holds the shipper's and the consignee's names and addresses, who signed, the bill of
 * lading, purchase order and pickup numbers, the pallet count and the ship and delivery days.
 * The consignee, the shipper's name and, once delivered, who signed are kept; the shipper's state
 * only settles the clocks' zone.
 */
export function parseTrackingprod(tenant: TrackingprodTenant, payload: unknown, raw: string): CarrierResult {
  return new Reader(tenant).parse(payload, raw);
}

function json(tenant: TrackingprodTenant, body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(tenant.provider, `${tenant.name} answered with a browser check`, { cause });
    throw new SchemaError(tenant.provider, `${tenant.name} returned a reply that is not JSON`, { cause });
  }
}

/** Looks a PRO number up as the widget does, with one more try after a lookup that fails to connect or hangs. */
export class TrackingprodTracker {
  constructor(
    private readonly tenant: TrackingprodTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { tenant } = this;
    const { provider, name } = tenant;
    const number = normalizeTrackingprodNumber(tenant, raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The widget also sends a reCAPTCHA token and a key from its settings; the service needs neither.
      const { response, bytes } = await fetchBounded(tenant.api, { method: 'POST', signal, headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
      }, body: JSON.stringify({ trackingType: 'PRO', trackingNumber: number }) }, { provider,
        timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: TRACKINGPROD_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
        allowHttpStatuses: [...REDIRECTS, 400, 404, 410] });
      if (REDIRECTS.includes(response.status)) throw new TransportError(provider, `${name} redirected its tracking lookup`);
      // The service reads a number without a shipment from a 200 reply; a 404 is a moved route.
      if (response.status === 404 || response.status === 410) throw new TransportError(provider, `${name} tracking lookup is unavailable`);
      // The service's validation answer: the request no longer has the shape it expects.
      if (response.status === 400) throw new SchemaError(provider, `${name} refused the tracking request`, { status: 400 });
      return parseTrackingprod(tenant, json(tenant, decodeText(bytes)), number);
    };
    // The first try gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: tenant.id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A carrier's adapter on its tracking service: `direct`, then `retry`; recognition makes the same lookup. */
export const trackingprodAdapter = (tenant: TrackingprodTenant): AdapterFactory => (environment) => {
  const tracker = new TrackingprodTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.id, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTrackingprodNumber(tenant, number))),
  };
};
