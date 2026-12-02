import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { shengyueStage } from './status.js';

export const PROVIDER = 'Shengyue';
export const SHENGYUE_ORIGIN = 'https://shengyue56.com';
export const SHENGYUE_MAX_BYTES = 512 * 1024;
// The platform's longest history is far shorter; a longer list is not its answer.
const MAX_TRACKS = 500;
// Its answer for a number it holds no row for.
const NO_TRACKS = '暂无轨迹信息';

/**
 * Rows keep their wall clocks: the reply states no zone, and the delivery carrier's rows come on its own clock.
 * USPS's row at midnight carries only its day.
 */
export const shengyueClock = (row: HualeiRow): 'wall' | 'day' => (row.clock.endsWith(' 00:00:00') ? 'day' : 'wall');

/**
 * Shengyue's (盛越国际) tracker relays one record of its Hualei tenant as JSON, with the platform's rows and the
 * line's and the delivery carrier's copies in one list.
 */
export const SHENGYUE: HualeiTenant = { carrier: 'shengyue', provider: PROVIDER, origin: SHENGYUE_ORIGIN, stage: shengyueStage, clock: shengyueClock };

/** The number as the tracker takes it: 6 to 40 letters, digits and dashes, upper case. */
export const normalizeShengyueNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const field = (reply: Record<string, unknown>, key: string): string => {
  const value = reply[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
  return value.trim();
};
const identity = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/**
 * The tracker's reply for one number. It echoes the number asked, not the record's own, so the echo binds the
 * reply to the lookup; the record behind it is the one the platform finds the number in.
 */
export function parseShengyue(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeShengyueNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.success) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (identity(field(payload, 'trackingNumber')) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const { tracks } = payload;
  if (!Array.isArray(tracks) || tracks.length > MAX_TRACKS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const destination = field(payload, 'destination');
  const product = field(payload, 'productName');
  const status = field(payload, 'status');
  // An order the platform holds without a row yet still has its destination, product or status.
  if (!tracks.length && !destination && !product && !status) {
    if (field(payload, 'errorMessage') === NO_TRACKS) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a history or its no-row message`);
  }
  const trackDetails = tracks.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    return { track_date: field(row, 'date'), track_content: field(row, 'content'), track_location: field(row, 'location') };
  });
  // The platform's own track interface's layout, which the shared reader takes.
  const record = { trackingNumber: number, consigneeCountry: destination, productKindName: product, trackDetails };
  const result = parseHualeiTrack([{ ack: 'true', data: [record] }], number, SHENGYUE, readAt);
  if (!result) throw new SchemaError(PROVIDER, `${PROVIDER} returned a record the reader could not bind`);
  return result;
}
