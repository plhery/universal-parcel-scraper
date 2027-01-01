import { DateTime } from 'luxon';
import { isJntCargoTrackingNumber } from '../../core/detection/jntCargo.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { jntCargoStage } from './status.js';

export const JNT_CARGO_PROVIDER = 'j-and-t-cargo';
export const JNT_CARGO_ENDPOINT = 'https://office.jtcargo.co.id/official/waybill/trackingCustomerByWaybillNo';
export const JNT_CARGO_MAX_BYTES = 2_000_000;
const MAX_SCANS = 500;

/**
 * One country's J&T Cargo network. Each runs the same tracking platform on its own host, with its own waybills and
 * histories: `j-and-t-cargo-ph` reads the Philippines' with this module.
 */
export interface JntCargoNetwork {
  /** The carrier id, which names the provider of its errors and steps. */
  readonly id: string;
  /** The name its errors give. */
  readonly name: string;
  /** The network's `trackingCustomerByWaybillNo`. */
  readonly endpoint: string;
  /** The `language` header its tracking page sends, where the scan labels follow it and not the body's `langType`. */
  readonly language?: string;
  /** Whether its lookup takes the waybill, as normalized. */
  readonly accepts: (number: string) => boolean;
  /** The error for a waybill it does not take. */
  readonly layout: string;
  /** The stage of a scan code. */
  readonly stage: (code: string) => Stage | undefined;
}

export const JNT_CARGO_INDONESIA: JntCargoNetwork = {
  id: JNT_CARGO_PROVIDER, name: 'J&T Cargo', endpoint: JNT_CARGO_ENDPOINT, accepts: isJntCargoTrackingNumber,
  layout: 'J&T Cargo requires a supported master or piece waybill', stage: jntCargoStage,
};

export function normalizeJntCargoNumber(raw: string, network: JntCargoNetwork = JNT_CARGO_INDONESIA): string {
  const number = normalizeTrackingNumber(raw);
  if (!network.accepts(number)) throw new InvalidInputError(network.id, network.layout);
  return number;
}

function invalid(network: JntCargoNetwork, message = 'returned an invalid tracking reply'): never {
  throw new SchemaError(network.id, `${network.name} ${message}`);
}

function optionalText(network: JntCargoNetwork, value: unknown, limit: number): string {
  if (value != null && typeof value !== 'string') invalid(network, 'returned an invalid scan field');
  return clean(value, limit);
}

/** UTC validates the calendar only: the feed states no zone, and Indonesia has three. */
function localClock(network: JntCargoNetwork, value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) {
    invalid(network, 'returned an invalid scan clock');
  }
  const local = value.replace(' ', 'T');
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!parsed.isValid || parsed.year < 2000) invalid(network, 'returned an invalid scan clock');
  return local;
}

function project(network: JntCargoNetwork, row: unknown, number: string): CarrierEvent {
  if (!isRecord(row) || row.billCode !== number) invalid(network, 'returned a scan of a different waybill');
  const code = typeof row.code === 'number' && Number.isInteger(row.code) && row.code >= 0 && row.code <= 999999
    ? String(row.code) : typeof row.code === 'string' && /^\d{1,6}$/.test(row.code) ? row.code : invalid(network, 'returned an invalid scan code');
  // These are the feed's fixed labels. The customer sentence names the courier
  // or the signer with a phone, so it is never a scan's description.
  const description = optionalText(network, row.status, 100) || optionalText(network, row.scanTypeName, 100);
  if (!description) invalid(network, 'returned an empty scan label');
  const location = [optionalText(network, row.scanNetworkCity, 100), optionalText(network, row.scanNetworkProvince, 100)].filter(Boolean).join(', ');
  const mapped = network.stage(code);
  const wording = mapped ? undefined : classifyWording(description, 'pending');
  return { description, local_time: localClock(network, row.scanTime), provider_code: code,
    ...(location ? { location } : {}),
    stage: mapped ?? wording!.stage, stage_source: mapped ? 'carrier_map' : wording!.source };
}

// The scan that hands the parcel to its courier, and the one that sends it back.
const ROUND = '94';
const RETURN = '172';

/**
 * The courier of the newest round and their mobile. The staff of the pickup, whom the feed's sentences call a courier
 * too, and of the hubs are nobody the recipient meets. A parcel on its way back is brought to its sender.
 */
function courierOf(scans: readonly Record<string, unknown>[]): NamedCourier | null {
  const coded = (code: string) => scans.find(scan => String(scan.code) === code);
  const round = coded(ROUND);
  if (!round || coded(RETURN)) return null;
  const name = clean(round.staffName, 120);
  const phone = clean(round.staffContact, 40);
  return { ...(/\p{L}/u.test(name) ? { name } : {}), ...(/\d/.test(phone) ? { phone } : {}) };
}

/** Parse exactly the requested master or piece, never an aggregate of related waybills. */
export function parseJntCargo(payload: unknown, rawNumber: string, network: JntCargoNetwork = JNT_CARGO_INDONESIA): CarrierResult {
  const number = normalizeJntCargoNumber(rawNumber, network);
  const { id, name } = network;
  if (!isRecord(payload) || typeof payload.code !== 'number' || !Number.isInteger(payload.code)
    || typeof payload.succ !== 'boolean' || typeof payload.fail !== 'boolean') invalid(network);
  // The official client treats these as expired/refused account authentication.
  // A future gate must not be reported as a missing shipment.
  if ([148013016, 148013017].includes(payload.code)) throw new ChallengeError(id, `${name} refused tracking authentication`);
  if (payload.code !== 1 || !payload.succ || payload.fail) throw new IndeterminateError(id, `${name} could not complete the tracking request`);
  if (!Array.isArray(payload.data)) invalid(network);
  if (!payload.data.length) throw new IndeterminateError(id, `${name} returned no identity-bound history`);
  if (payload.data.length !== 1) invalid(network, 'returned several waybills');
  const bill: unknown = payload.data[0];
  if (!isRecord(bill) || bill.keyword !== number) invalid(network, 'returned a different waybill');
  // Unknown numbers return a success envelope with the query echoed and null
  // shipment fields. That placeholder does not establish absence or ownership,
  // but its reason tells J&T Cargo's answer from an outage.
  if (bill.details === null || Array.isArray(bill.details) && !bill.details.length) {
    throw new IndeterminateError(id, `${name} returned the waybill without shipment history`,
      bill.details === null ? { reason: 'portal_not_found' } : {});
  }
  if (!Array.isArray(bill.details)) invalid(network);
  if (bill.details.length > MAX_SCANS) invalid(network, 'returned excessive tracking history');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const scan of bill.details) {
    const event = project(network, scan, number);
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push(event); }
  }
  // The public client displays this newest-first order. Local clocks cannot
  // safely reorder scans between facilities in different Indonesian zones.
  const latest = events[0]!;
  const stage = latest.stage_source === 'none' ? undefined : latest.stage as Stage | undefined;
  const service = optionalText(network, bill.expressTypeName, 80);
  const scans = bill.details as Record<string, unknown>[];
  const city = clean(bill.receiverCityName, 100);
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description, last_update: null, last_update_local: latest.local_time,
    ...(service ? { service_name: service } : {}), ...(city ? { receiver_address: city } : {}),
    ...courierFields([courierOf(scans)]), ...(events.length > 100 ? { history_truncated: true } : {}),
    events: events.slice(0, 100) };
}

export function parseJntCargoJson(text: string, number: string, network: JntCargoNetwork = JNT_CARGO_INDONESIA): CarrierResult {
  if (text.length > JNT_CARGO_MAX_BYTES || new TextEncoder().encode(text).length > JNT_CARGO_MAX_BYTES) invalid(network, 'returned excessive tracking data');
  const body = text.replace(/^\uFEFF/, '').trim();
  if (/^</.test(body) && /<title>\s*Just a moment|cf-chl-|challenge-platform|cf-turnstile|captcha|access denied|captcha-delivery\.com/i.test(body)
    || /^access denied\b/i.test(body)) {
    throw new ChallengeError(network.id);
  }
  if (!body) throw new IndeterminateError(network.id, `${network.name} returned an empty reply`);
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { invalid(network, 'returned invalid tracking JSON'); }
  return parseJntCargo(payload, number, network);
}
