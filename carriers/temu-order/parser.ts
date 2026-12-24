import { DateTime, IANAZone } from 'luxon';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { speedafSigner, speedafStageWording, speedafWording } from '../speedaf/parser.js';
import { ORDERED, temuOrderStage } from './status.js';

export const PROVIDER = 'Temu';
export const MAX_BYTES = 3_000_000;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const STATE = 'window.rawData=';
// Temu's bot checks, answered with HTTP 200: a short page of obfuscated script, or the shared page without its
// state, over which a frame opens a puzzle.
const CHALLENGE = /\/bgn_verification\.html|_0x[0-9a-f]{4,6}/;

/** The JSON object that starts at `start`, read to its closing brace. */
function objectAt(text: string, start: number): unknown {
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '\\') index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) {
      try { return JSON.parse(text.slice(start, index + 1)); } catch { return undefined; }
    }
  }
  return undefined;
}

/** The state Temu renders the shared page from. */
function pageStore(html: string): Record<string, unknown> {
  const start = html.indexOf(STATE);
  if (start < 0) {
    if (CHALLENGE.test(html)) throw new ChallengeError(PROVIDER, 'Temu asked for a browser check');
    throw new SchemaError(PROVIDER, 'Temu returned a page without its state');
  }
  const state = objectAt(html, start + STATE.length);
  if (!isRecord(state) || !isRecord(state.store)) throw new SchemaError(PROVIDER, 'Temu returned an invalid page state');
  return state.store;
}

/** A field by its name on the phone's page (`track_info_list`) or the computer's (`trackInfoList`). */
function field(row: Record<string, unknown>, name: string): unknown {
  return row[name] ?? row[name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())];
}

function text(row: Record<string, unknown>, name: string, maxLength: number): string {
  const value = field(row, name);
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Temu returned an invalid ${name}`);
  return clean(value, maxLength);
}

/** Whether a number with its middle starred, as the shared page shows it, is this one: "NG02******6117". */
export function isMaskOf(masked: string, number: string): boolean {
  const parts = /^([A-Z0-9]*)\*+([A-Z0-9]*)$/.exec(masked.toUpperCase());
  if (!parts) return masked.toUpperCase() === number.toUpperCase();
  const [, head, tail] = parts as unknown as [string, string, string];
  const whole = number.toUpperCase();
  return head.length + tail.length >= 4 && whole.length > head.length + tail.length && whole.startsWith(head) && whole.endsWith(tail);
}

/**
 * The clock the page writes its times on: the zone its state names, which is the `timezone` cookie's,
 * and UTC when it names none, as for a visitor without the cookie.
 */
function pageZone(store: Record<string, unknown>): string {
  const named = store.$timezone ?? (isRecord(store.localInfo) ? store.localInfo.timezone : undefined);
  if (named === undefined || named === null || named === '') return 'UTC';
  if (typeof named !== 'string' || !IANAZone.isValidZone(named)) throw new SchemaError(PROVIDER, 'Temu returned an unknown time zone');
  return named;
}

/** "December 21, 2026, 6:59 pm" on the page's clock, as an instant. */
function instant(value: string, zone: string): string {
  const read = firstOccurrence(DateTime.fromFormat(value, 'LLLL d, yyyy, h:mm a', { locale: 'en-US', zone }));
  const iso = read.isValid ? read.toUTC().toISO({ suppressMilliseconds: true }) : null;
  if (!iso) throw new SchemaError(PROVIDER, 'Temu returned an invalid step time');
  return iso;
}

// The courier of a round, in 【】 after Speedaf's label, then their phone in a second pair where the country shows it.
const ROUND_COURIER = /(?:(?:delivery|the) courier is|派件员是)\s*【([^】]*)】(?:\s*【([^】]*)】)?/i;

/** The courier the newest round names, with their phone when it is whole. */
function roundCourier(newestFirst: readonly CarrierEvent[]): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  for (const { stage, description } of newestFirst) {
    const match = stage === 'out_for_delivery' ? ROUND_COURIER.exec(description ?? '') : null;
    const name = clean(match?.[1], 100);
    if (!/\p{L}/u.test(name)) continue;
    const phone = clean(match![2], 40);
    return { courier_name: name, ...(/^\+?[\d\s().-]{6,}$/.test(phone) ? { courier_phone: phone } : {}) };
  }
  return {};
}

interface Step { heading: string; wording: string; time: string; stage: Stage | null; source: string | null }

function step(row: unknown, zone: string): Step {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Temu returned an invalid step');
  const heading = text(row, 'track_status', 60);
  // A relayed scan names the clerk, the courier and who signed, as Speedaf's do; its stage is read without them.
  const wording = speedafWording(text(row, 'track_desc', 500)) || heading;
  if (!wording) throw new SchemaError(PROVIDER, 'Temu returned a step without wording');
  const read = temuOrderStage(heading || null, speedafStageWording(wording));
  return { heading, wording, time: instant(text(row, 'operator_time', 60), zone), stage: read?.stage ?? null, source: read?.source ?? null };
}

/**
 * Temu's shared tracking page for one parcel of an order: its steps from the shop's warehouse to the
 * destination country, then the delivery carrier's scans, which Temu relays. The page shows the parcel's
 * number with its middle starred, so the parcel asked about must fit what is left of it.
 */
export function parseTemuOrder(html: string, number: string): CarrierResult {
  const store = pageStore(html);
  const parcel = store.trackInfo;
  if (!isRecord(parcel)) throw new SchemaError(PROVIDER, 'Temu returned a page without its parcel');
  // A link past its fifteen days, one its owner stopped and one Temu never gave all answer so.
  if (field(parcel, 'is_valid') === false) {
    throw new IndeterminateError(PROVIDER, 'Temu no longer opens the tracking link', { reason: 'session_rejected' });
  }
  const masked = text(parcel, 'way_bill_sn', 64);
  if (!masked || !isMaskOf(masked, number)) throw new IndeterminateError(PROVIDER, 'Temu answered for another parcel');
  const rows = field(parcel, 'track_info_list');
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Temu returned a parcel without its steps');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Temu returned an oversized history');
  const zone = pageZone(store);
  const steps = rows.map((row) => step(row, zone));
  if (!steps.length) throw new IndeterminateError(PROVIDER, 'Temu lists no step for the parcel');

  // The page lists the newest step first; the sort keeps its order for steps of the same minute.
  steps.sort((left, right) => Date.parse(right.time) - Date.parse(left.time));
  // The order placed, paid, picked and packed is the shop's news, not the parcel's.
  const events: CarrierEvent[] = steps.filter(({ heading }) => heading !== ORDERED).map(({ heading, wording, time, stage, source }) => ({
    time, description: wording, ...(heading ? { provider_code: heading } : {}),
    ...(stage ? { stage, stage_source: source! } : {}),
  }));
  const newest = steps[0]!;
  const stage = events.length ? steps.find((one) => one.heading !== ORDERED && one.stage)?.stage : 'registered';
  const provider = field(parcel, 'provider_info');
  const carrier = isRecord(provider) ? carrierIdFromName(text(provider, 'provider_name', 80)) : undefined;
  const partner = carrier && carrier !== 'unknown' && carrier !== 'temu-order' ? carrier : undefined;
  const delivery = stage === 'delivered' ? events.find((event) => event.stage === 'delivered') : undefined;
  const signer = speedafSigner(delivery?.description ?? '');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.wording,
    last_update: events[0]?.time ?? null,
    ...(delivery?.time ? { delivered_at: delivery.time } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...roundCourier(events),
    // The parcel's number is the delivery carrier's own: its name says who holds it, else the number's shape may.
    ...(partner ? { delivery_carrier: partner } : { delivery_tracking_number: number }),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
