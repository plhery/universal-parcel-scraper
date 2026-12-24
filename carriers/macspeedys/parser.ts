/**
 * MacSpeedy's home page tracking form asks its plugin, `ajax.php?action=track_parcels`, with a token the page
 * carries. The reply is a list: empty for a number the site holds no parcel for, which the page reads as "Nothing
 * Found", or the parcels under the number, of which the page shows the first one's number, status, origin and
 * destination. There is no history and no time.
 */
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = "MacSpeedy's";
export const PAGE_MAX_BYTES = 2 * 1024 * 1024;
export const REPLY_MAX_BYTES = 64 * 1024;
const MAX_ROWS = 20;
// The form's script: `action: 'track_parcels', token: '<nonce>'`.
const TOKEN = /action:\s*'track_parcels',\s*token:\s*'([0-9a-f]{10})'/;
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * A number as the form takes it. Its customers track parcels by the numbers shops and couriers abroad give them, so
 * any letters and digits are taken.
 */
export function normalizeMacSpeedysNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 60 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!/^[A-Z0-9-]{6,40}$/.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking numbers are six to forty letters or digits`);
  return number;
}

/** The token the home page's tracking form sends, or null when the page no longer carries one. */
export function macSpeedysToken(html: string): string | null {
  return TOKEN.exec(html)?.[1] ?? null;
}

/** Markup the page writes as HTML, as text. */
function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  const stripped = value.replace(/<[^>]*>/g, ' ').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (entity: string, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
    const point = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
  return clean(stripped, 200);
}

const compact = (value: string): string => value.replace(/[\s-]+/g, '').toUpperCase();

/** The parcel the site holds under the number asked: its current status, without history. */
export function parseMacSpeedysReply(body: unknown, raw: string): CarrierResult {
  const number = normalizeMacSpeedysNumber(raw);
  if (!Array.isArray(body) || body.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!body.length) throw new NotFoundError(PROVIDER);
  // Only a parcel under the whole number is this one; a row for another number is never taken.
  const row: unknown = body.find((one) => isRecord(one) && typeof one.tracking_number === 'string' && compact(text(one.tracking_number)) === compact(number));
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another number`);
  const status = text(row.status);
  if (!status) throw new SchemaError(PROVIDER, `${PROVIDER} returned a parcel without a status`);
  const destination = clean(row.destination_name, 120);
  const country = countryCode(destination);
  return {
    status: 'unknown',
    provider_code: status,
    last_status_text: status,
    last_update: null,
    ...(country ? { destination_country: country } : destination ? { receiver_address: destination } : {}),
    summary_only: true,
    events: [],
  };
}
