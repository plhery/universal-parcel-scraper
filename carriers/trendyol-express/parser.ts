import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { epochMillisTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { trendyolStage } from './status.js';

export const PROVIDER = 'Trendyol Express';
export const TRENDYOL_MAX_BYTES = 1_000_000;
const ZONE = 'Europe/Istanbul';
const CHALLENGE = /_cf_chl_opt|cf-error-details|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

export function normalizeTrendyolNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^\d{16}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Trendyol Express shipment numbers have sixteen digits');
  return number;
}

/** The lookup the tracker's own page makes for the number in its address. */
export function trendyolLookupUrl(number: string): string {
  return `https://apigw.trendyol.com/delivery-cargo-tracking-bff/api/track?${new URLSearchParams({ trackingNumber: normalizeTrendyolNumber(number) })}`;
}

/** The scan's instant on Istanbul's clock, to the second. */
function scanTime(value: unknown): string {
  const time = typeof value === 'number' ? epochMillisTime(value) : null;
  const iso = time && DateTime.fromMillis(time.timestamp, { zone: ZONE }).startOf('second').toISO({ suppressMilliseconds: true });
  if (!iso) throw new SchemaError(PROVIDER, 'Trendyol Express returned an invalid scan time');
  return iso;
}

/** A name field: the recipient, or who took the parcel; anything without a letter is no name. */
function nameOf(value: unknown): string {
  const name = clean(clean(value, 200).replace(/^\s*teslim\s+alan(?:\s+kişi)?\s*:?\s*/i, ''), 120);
  return /\p{L}/u.test(name) ? name : '';
}

/** The facility of a scan as the page prints it: none on a seller's scan, and two retired names by the one it keeps. */
function facility(scan: JsonObject): string {
  if (clean(scan.company, 200)) return '';
  const name = clean(scan.xdockName, 200);
  return /Esenyurt (?:SC - |Transfer Merkezi-)KULLANILMAYACAK/.test(name) ? 'Esenyurt SC' : name;
}

function reply(body: string, status: number): JsonObject {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Trendyol Express answered with a browser check');
  if (new TextEncoder().encode(body).byteLength > TRENDYOL_MAX_BYTES) throw new SchemaError(PROVIDER, 'Trendyol Express returned an oversized reply');
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new SchemaError(PROVIDER, 'Trendyol Express returned a reply that is not JSON'); }
  if (!isRecord(data)) throw new SchemaError(PROVIDER, 'Trendyol Express returned no shipment');
  if (status === 404) {
    // The service's own words for a number it does not hold; another 404 is a missing address.
    if (data.status === 404 && /^cargo tracking not found$/i.test(clean(data.description, 100))) throw new NotFoundError(PROVIDER);
    throw new TransportError(PROVIDER, 'Trendyol Express answered HTTP 404', { status });
  }
  return data;
}

export function parseTrendyol(body: string, status: number, raw: string): CarrierResult {
  const number = normalizeTrendyolNumber(raw);
  const shipment = reply(body, status);
  // The order number beside it is the marketplace's reference and cannot confirm this lookup.
  const own = clean(shipment.deliveryNumber, 64);
  if (!own) throw new SchemaError(PROVIDER, 'Trendyol Express returned no shipment number');
  if (own !== number) throw new IndeterminateError(PROVIDER, 'Trendyol Express answered for another shipment');
  const rows = shipment.history ?? [];
  if (!Array.isArray(rows) || rows.length > 500) throw new SchemaError(PROVIDER, 'Trendyol Express changed its scan list');
  const events: (CarrierEvent & { time: string; description: string })[] = [];
  const seen = new Set<string>();
  let signer = '';
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Trendyol Express changed its scan layout');
    const time = scanTime(row.actionDate);
    const wording = clean(row.description, 200);
    if (!wording) throw new SchemaError(PROVIDER, 'Trendyol Express returned an unnamed scan');
    const code = /^[A-Z][A-Z_]{1,59}$/.exec(clean(row.type, 80))?.[0];
    const staged = trendyolStage(wording, code);
    // The page's own lines under the scan's label: the facility, and the delivery's acknowledgement.
    const acknowledged = clean(row.deliveredInfo, 200);
    const note = [facility(row), acknowledged].filter(Boolean).join(', ');
    const description = note ? `${wording} (${note})` : wording;
    const location = clean(row.location, 160);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!signer && staged?.stage === 'delivered') signer = nameOf(acknowledged);
    events.push({ time, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // The reply lists newest first; the points of its progress are steps still to come.
  const staged = events.find(event => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const progress = isRecord(shipment.progress) ? shipment.progress : {};
  const delivered = stage === 'delivered' || progress.status === 'delivered';
  // The page names the recipient, and estimates a day, only for a parcel on its way to one.
  const kind = isRecord(shipment.packageType) ? clean(shipment.packageType.type, 40) : '';
  const toRecipient = !delivered && (['HD', 'INTERNATIONAL'].includes(kind) || (kind === 'DOLAP' && shipment.packageAccepted === true));
  const recipient = toRecipient && isRecord(shipment.receiver) ? shipment.receiver : {};
  const receiver = nameOf(recipient.name);
  const address = isRecord(recipient.address) ? clean(recipient.address.address, 300) : '';
  // Not once a return began. The day can be one that has passed, or a missed round's. For a parcel the
  // recipient fetches at the branch it is the day it gets there.
  const estimated = (toRecipient && shipment.isXDockDispatch !== true) || (!delivered && kind === 'PUDO')
    ? /^\d{4}-\d{2}-\d{2}$/.exec(clean(shipment.estimatedDeliveryDate, 20))?.[0] : undefined;
  const returning = events.some((event) => event.stage === 'returned' || /(?:^|\s)[iİ]ade(?:\s|$)/i.test(event.description));
  const estimate = estimated && DateTime.fromISO(estimated).isValid && !returning && isDayAhead(estimated, events, (event) => event.time) ? estimated : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    last_status_text: clean(progress.desc, 200) || events[0]!.description,
    last_update: events[0]!.time, expected_delivery: estimate,
    timezone: ZONE, events,
  };
}
