import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { languageStageStatus } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { qatarPostStage } from './status.js';

export const PROVIDER = 'Qatar Post';
export const QATAR_MAX_BYTES = 1_000_000;
export function normalizeQatarPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isValidS10TrackingNumber(number)) throw new InvalidInputError(PROVIDER, 'Qatar Post guest tracking needs a valid postal S10 identifier');
  return number;
}

function text(row: Record<string, unknown>, key: string, max = 500): string {
  const value = row[key];
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER, 'Qatar Post returned a malformed tracking field');
  return clean(value, max);
}
function identity(value: unknown, number: string): boolean {
  return typeof value === 'string' && value.length <= 64 && normalizeTrackingNumber(value) === number;
}
function clock(value: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/.exec(paddedDate(value));
  const day = m ? calendarDay(Number(m[3]), Number(m[1]), Number(m[2])) : null;
  if (!day || !m) throw new SchemaError(PROVIDER, 'Qatar Post returned an invalid scan clock');
  return `${day}T${m[4]}`;
}

// What the reply writes for a detail it does not have.
const NO_DETAIL = /^(?:NA|N\/A|null|0+|-+)$/i;
const detail = (value: unknown, max = 120) => { const text = cleanScalar(value, max); return NO_DETAIL.test(text) ? '' : text; };

/** The recipient with their Qatari address (building, street and zone, then the P.O. box and town), the service and who signed for a delivery. */
function shipmentDetails(payload: Record<string, unknown>, item: Record<string, unknown>, delivered: boolean): Partial<CarrierResult> {
  const address = isRecord(payload.receiverAddress) ? payload.receiverAddress : {};
  const own = isRecord(item.recepient_dtls) ? item.recepient_dtls : {};
  // The name can end with an empty or bracketed second name, "NAME [ name ]".
  const recipient = (detail(address.customerName, 160) || detail(payload.customerName, 160)).replace(/\s*\[[^\]]*\]\s*$/, '');
  const labelled = (pairs: [string, unknown][]) => pairs.map(([label, value]) => { const text = detail(value, 60); return text ? `${label} ${text}` : ''; }).filter(Boolean).join(', ');
  const place = [labelled([['P.O. Box', address.customerPOBOXNumber]]), detail(address.customerPostCode, 20) || detail(address.customerZipCode, 20), detail(own.city, 80)];
  const lines = [detail(address.customerAddress1, 200), detail(address.customerAddress2, 200), detail(address.customerLocationDetails, 200),
    labelled([['Unit', address.customerAddressUnit], ['Building', address.customerAddressBuilding], ['Street', address.customerAddressStreet], ['Zone', address.customerAddressZone]]),
    place.filter(Boolean).join(', ')].filter(Boolean).join('\n');
  const signer = delivered ? detail(item.signatory_name, 160) : '';
  const service = detail(payload.deliveryType);
  return { ...(recipient ? { receiver_name: recipient } : {}), ...(lines ? { receiver_address: lines } : {}),
    ...(signer ? { signed_by: signer } : {}), ...(service ? { service_name: service } : {}),
    ...(payload.mailFlow === 'Inbound' ? { destination_country: 'QA' } : {}),
    // The only reply seen with this clock is of a delivered item, so it is named and not read as the estimate.
    ...(delivered ? {} : unreadEstimates({ 'otherDetails.response[].line_item_dtls.exp_delivery_time': item.exp_delivery_time })) };
}

/** HTTP status and number binding are required for the guest endpoint's explicit negative. */
export function parseQatarPostResponse(body: string, status: number, raw: string): CarrierResult {
  const number = normalizeQatarPostNumber(raw);
  if (new TextEncoder().encode(body).byteLength > QATAR_MAX_BYTES) throw new SchemaError(PROVIDER, 'Qatar Post returned an oversized response');
  if (status === 410) throw new TransportError(PROVIDER, 'Qatar Post guest tracking is unavailable', { status });
  if (status === 403) throw new ChallengeError(PROVIDER, 'Qatar Post refused its public guest request');
  if (/^\s*</.test(body)) {
    if (/Request Rejected|captcha|_cf_chl_opt|<title>\s*(?:Just a moment|Access Denied)|verify.*human/i.test(body)) throw new ChallengeError(PROVIDER, 'Qatar Post returned browser verification');
    throw new SchemaError(PROVIDER, 'Qatar Post returned HTML instead of tracking JSON');
  }
  if (status === 404) {
    if (body.trim() === `Order with tracking number : ${number} Does not exist`) throw new NotFoundError(PROVIDER);
    throw new TransportError(PROVIDER, 'Qatar Post returned an unbound missing-route response', { status });
  }
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { throw new SchemaError(PROVIDER, 'Qatar Post returned unreadable tracking JSON'); }
  if (isRecord(payload) && payload.message === 'Invalid token') throw new ChallengeError(PROVIDER, 'Qatar Post refused guest verification');
  if (status !== 200) throw new TransportError(PROVIDER, 'Qatar Post could not answer guest tracking', { status });
  return parseQatarPost(payload, number);
}

export function parseQatarPost(payload: unknown, raw: string): CarrierResult {
  const number = normalizeQatarPostNumber(raw);
  if (!isRecord(payload) || !identity(payload.trackingNumber, number) || !identity(payload.orderAWBNumber, number)
    || !isRecord(payload.otherDetails) || !Array.isArray(payload.otherDetails.response)
    || !payload.otherDetails.response.length || payload.otherDetails.response.length > 10) throw new SchemaError(PROVIDER, 'Qatar Post returned no matching tracking envelope');
  const matches = payload.otherDetails.response.filter((row: unknown) => isRecord(row) && isRecord(row.line_item_dtls)
    && identity(row.line_item_dtls.tracking_number, number));
  if (matches.length !== 1 || !isRecord(matches[0])) throw new SchemaError(PROVIDER, 'Qatar Post returned no unique matching shipment');
  const shipment = matches[0];
  if (!Array.isArray(shipment.track_trace_details) || shipment.track_trace_details.length > 500
    || !Number.isSafeInteger(shipment.total_count) || Number(shipment.total_count) < shipment.track_trace_details.length
    || Number(shipment.total_count) > 10_000 || !isRecord(payload.currentStatus)) throw new SchemaError(PROVIDER, 'Qatar Post changed its shipment history');
  const events: CarrierEvent[] = [], seen = new Set<string>();
  for (const row of shipment.track_trace_details) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Qatar Post returned a malformed scan');
    const description = text(row, 'event_name_en') || text(row, 'event_name_ar');
    const code = text(row, 'event_code', 32), location = text(row, 'branch', 160);
    if (!description || !/^[A-Z0-9]{1,32}$/.test(code)) throw new SchemaError(PROVIDER, 'Qatar Post returned an unnamed scan');
    const local = clock(text(row, 'date_time', 40)), key = JSON.stringify([local, description, code, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = qatarPostStage(code, description);
    events.push({ local_time: local, description, provider_code: code, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  // The app returns oldest first, including origin scans. Retain its sequence without comparing different facility zones.
  events.reverse();
  const newest = events[0];
  const summary = text(payload.currentStatus, 'currentStatusDescription');
  const summaryCode = payload.currentStatus.currentStatusCode;
  if (!Number.isSafeInteger(summaryCode) || Number(summaryCode) < 0 || Number(summaryCode) > 10_000 || !summary) throw new SchemaError(PROVIDER, 'Qatar Post changed its current status');
  const headline = qatarPostStage(String(summaryCode), summary);
  const details = (stage?: string) => shipmentDetails(payload, isRecord(shipment.line_item_dtls) ? shipment.line_item_dtls : {}, stage === 'delivered');
  if (!newest) {
    if (headline?.stage !== 'delivered') throw new NoHistoryError(PROVIDER, 'Qatar Post returned no dated shipment scans');
    return { status: 'delivered', current_stage: headline.stage, current_stage_source: headline.source,
      last_status_text: summary, provider_code: String(summaryCode), last_update: null, summary_only: true, ...details(headline.stage), events: [] };
  }
  const staged = headline ?? qatarPostStage(newest.provider_code!, newest.description!);
  const incomplete = Number(shipment.total_count) > shipment.track_trace_details.length || events.length > 100
    || !!(headline && headline.stage !== newest.stage);
  return { status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: headline ? summary : newest.description, provider_code: String(summaryCode),
    last_update: null, last_update_local: newest.local_time, ...(incomplete ? { history_truncated: true } : {}), ...details(staged?.stage), events: events.slice(0, 100) };
}
