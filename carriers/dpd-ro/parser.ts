import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { speedyDeliveryPartner, speedyReplyShape } from '../speedy/parser.js';
import { speedyPlace } from '../speedy/place.js';
import { CONTENTS_CHECK_CODES, SPEEDY_RETURN } from '../speedy/status.js';
import { dpdRoOperation, dpdRoPhase } from './status.js';

export const PROVIDER = 'DPD Romania';
export const DPD_RO_MAX_BYTES = 512_000;

/** DPD Romania's waybills, return waybills included, are eleven digits starting with 8. */
export function normalizeDpdRoNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^8\d{10}$/.test(number)) throw new InvalidInputError(PROVIDER, 'DPD Romania waybills are eleven digits starting with 8');
  return number;
}

// MyDPD's "the specified options were not found" page, which the endpoint
// answers for a waybill it does not know; a removed route returns it too.
const MISSING_PAGE = /Optiunile specificate nu au fost gasite/;
// The endpoint's reply for a shipment it held and has since dropped from its records.
const EXPIRED = /"reason"\s*:\s*"shipment-data-no-longer-available"/;
// Cloudflare's interstitial. MyDPD's own pages load Cloudflare's passive
// script, and its sign-in page a Turnstile widget, so neither marks a challenge.
const CHALLENGE_PAGE = /<title>\s*(?:Just a moment|Un instant)|_cf_chl_opt/i;

// An estimate is kept while the parcel is still on its way to the recipient.
const ON_THE_WAY = new Set<Stage>(['registered', 'accepted', 'in_transit', 'out_for_delivery', 'customs']);
// DPD's Predict message to the recipient, whose note is the delivery window on its day, "09:00 - 12:00".
const PREDICT = '175';
const PREDICT_WINDOW = /^([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/;

/** Read one reply of the public track endpoint: a shipment, a missing one, or a failure of its own kind. */
export function parseDpdRoReply(status: number, body: string, rawNumber: string): CarrierResult {
  if (status === 404) {
    if (MISSING_PAGE.test(body)) throw new NotFoundError(PROVIDER);
    if (EXPIRED.test(body.slice(0, 4_000))) throw new IndeterminateError(PROVIDER, 'DPD Romania no longer holds this shipment', { reason: 'history_expired' });
    throw new TransportError(PROVIDER, 'DPD Romania tracking endpoint is unavailable');
  }
  // A token the Turnstile check did not issue.
  if (status === 406) throw new ChallengeError(PROVIDER, 'DPD Romania refused its Turnstile check', { status });
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE_PAGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'DPD Romania answered with a browser challenge', { cause });
    throw new SchemaError(PROVIDER, 'DPD Romania returned invalid tracking JSON', { cause });
  }
  // Without a Turnstile token the endpoint answers every waybill with an empty object.
  if (isRecord(payload) && Object.keys(payload).length === 0) throw new ChallengeError(PROVIDER, 'DPD Romania answers only its tracker page once its Turnstile check passes');
  return parseDpdRo(payload, rawNumber);
}

const comments = (row: Record<string, unknown> | undefined) =>
  (Array.isArray(row?.comments) ? row.comments.slice(0, 20) : []).filter(isRecord);

/** The "Expected Delivery Date: DD.MM.YYYY" note on a scan, as an ISO day. */
function estimateOf(row: Record<string, unknown>): string | null {
  for (const comment of comments(row)) {
    const match = /^Expected Delivery Date:\s*(\d{2})\.(\d{2})\.(\d{4})$/i.exec(paddedDate(clean(comment.text, 64)));
    if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  }
  return null;
}

interface Scan { event: CarrierEvent; at: number; row: Record<string, unknown> }

/**
 * The window a Predict scan's note gives, on the scan's day and wall clock, as
 * `YYYY-MM-DD HH:MM–HH:MM`. A window that ended before the newest scan is passed.
 */
function predictWindowOf(scan: Scan, newest: number): string | null {
  if (scan.event.provider_code !== PREDICT || !scan.event.time) return null;
  const sent = DateTime.fromISO(scan.event.time, { setZone: true });
  if (!sent.isValid) return null;
  for (const comment of comments(scan.row)) {
    const match = PREDICT_WINDOW.exec(clean(comment.text, 32));
    if (!match) continue;
    const ends = sent.set({ hour: Number(match[3]), minute: Number(match[4]), second: 0, millisecond: 0 });
    if (ends.toMillis() < newest) return null;
    const day = sent.toISODate();
    return windowEstimate(`${day} ${match[1]}:${match[2]}`, `${day} ${match[3]}:${match[4]}`).expected_delivery;
  }
  return null;
}

// Who took the parcel, as the delivery scan's note names them, masked: "received from: ABC****".
const RECEIVED_FROM = /^received from:\s*(.+)$/i;

/** The name a delivery scan's note gives for who took the parcel. */
function signatoryOf(delivery: Scan | undefined): string {
  for (const comment of comments(delivery?.row)) {
    const name = clean(RECEIVED_FROM.exec(clean(comment.text, 200))?.[1], 120);
    if (/\p{L}/u.test(name)) return name;
  }
  return '';
}

// The scan of a parcel prepared for collection. As Speedy's, its notes name the office or locker with a link to
// the map of offices, and give its address in the note after it.
const PREPARED = '134';
const OFFICE_MAP = /^https:\/\/[^/?#]+\/(?:[^?#]*\/)?officesmap/i;

/** The office or locker a scan names: its name, then its address. */
function officeOf(row: Record<string, unknown> | undefined): string {
  const notes = comments(row);
  const at = notes.findIndex(comment => OFFICE_MAP.test(clean(comment.url, 300)));
  const name = at >= 0 ? clean(notes[at]!.text, 160) : '';
  const next = notes[at + 1];
  const address = name && next && !clean(next.url, 300) ? clean(next.text, 200) : '';
  return [name, address].filter(Boolean).join('\n');
}

export function parseDpdRo(payload: unknown, rawNumber: string): CarrierResult {
  return parseMyDpdShipment(payload, normalizeDpdRoNumber(rawNumber), PROVIDER);
}

/**
 * The shipment in a reply of MyDPD's public track endpoint, for the carrier whose MyDPD answered: DPD Romania's,
 * or DPD Greece's copy of the same software. `number` is the whole waybill asked, which the reply must name.
 */
export function parseMyDpdShipment(payload: unknown, number: string, provider: string): CarrierResult {
  if (!isRecord(payload) || !Array.isArray(payload.events) || payload.events.length > 300) {
    throw new SchemaError(provider, `${provider} returned a reply without its scans (${speedyReplyShape(payload)})`);
  }
  if (cleanScalar(payload.barcode, 32) !== number) throw new SchemaError(provider, `${provider} did not identify the requested waybill`);
  const info = isRecord(payload.info) ? payload.info : {};

  const scans: Scan[] = [];
  const seen = new Set<string>();
  for (const row of payload.events) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an incomplete scan`);
    const code = /^-?\d{1,6}$/.test(cleanScalar(row.operationCode, 8)) ? cleanScalar(row.operationCode, 8) : '';
    const at = explicitOffsetTime(row.dateTime);
    if (!code || !at) throw new SchemaError(provider, `${provider} returned a scan without a code or clock`);
    const { wording, stage } = dpdRoOperation(code);
    const location = speedyPlace(row.place);
    const event: CarrierEvent = { time: at.iso, description: clean(row.description, 200) || wording, provider_code: code,
      ...(location ? { location } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(code === SPEEDY_RETURN ? { return_state: 'under_way' } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); scans.push({ event, at: at.timestamp, row }); }
  }
  // The reply lists scans oldest first; equal clocks keep their order, reversed.
  const ordered = scans.map((scan, index) => ({ ...scan, index }))
    .sort((left, right) => right.at - left.at || right.index - left.index);
  const events = ordered.map(({ event }) => event);

  const phaseCode = clean(info.phase, 64);
  const phase = dpdRoPhase(phaseCode);
  if (!events.length && !phase) throw new SchemaError(provider, `${provider} returned a shipment without scans or a known phase`);
  const staged = events.find(event => event.stage);
  const stage = (staged ? staged.stage : phase?.stage) as Stage | undefined;
  const delivered = stage === 'delivered' ? events.find(event => event.stage === 'delivered') : undefined;
  // The newest scan with an estimate gives it: a Predict window not yet passed, or the expected day.
  const estimate = stage && ON_THE_WAY.has(stage)
    ? ordered.map((scan) => predictWindowOf(scan, ordered[0]!.at) ?? estimateOf(scan.row)).find(Boolean) ?? null
    : null;
  const delivery = delivered && ordered.find(({ event }) => event === delivered);
  const signatory = signatoryOf(delivery);
  // Where the parcel waits, or was collected from when nothing moved it after it was prepared there.
  const collected = delivery !== undefined && lastMovement(events.slice(ordered.indexOf(delivery) + 1)
    .filter(event => !CONTENTS_CHECK_CODES.has(event.provider_code ?? ''))) === 'ready_for_pickup';
  const pickupPoint = stage === 'ready_for_pickup' || collected
    ? officeOf(ordered.find(({ event }) => event.provider_code === PREPARED)?.row) : '';

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: events[0]?.description ?? phase!.wording,
    ...(events.length ? {} : { provider_code: phaseCode, summary_only: true }),
    last_update: events[0]?.time ?? null,
    expected_delivery: estimate,
    ...(delivered ? { delivered_at: delivered.time } : {}),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(signatory ? { signed_by: signatory } : {}),
    // Parcels for Cyprus, Shein's and Temu's among them, go on to ACS under its own number.
    ...speedyDeliveryPartner(payload.externalCarriermappings, number),
    events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}),
  };
}
