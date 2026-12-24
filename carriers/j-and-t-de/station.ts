/**
 * The pickup point that holds a parcel, which J&T's tracking page names to a reader who enters the recipient's
 * postcode: `verifyStationPostCode` gives a token for the right one, and `stationDetail` the point for that token.
 */
import { SchemaError } from '../../core/errors/index.js';
import type { PointAnswer } from '../../core/runner/postcodePoint.js';
import { cleanScalar, decodeText, escapeRegExp, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { checkJAndTIdentity, J_AND_T_APP_ID, J_AND_T_MAX_BYTES, J_AND_T_SIGNING_KEY, J_AND_T_ZONE, jAndTFailure, jAndTSignature, readJAndTJson } from '../j-and-t-au/official.js';
import { J_AND_T_DE, PROVIDER } from './parser.js';

const LOOKUPS = new URL('.', J_AND_T_DE.api).href;
export const J_AND_T_DE_VERIFY = `${LOOKUPS}verifyStationPostCode`;
export const J_AND_T_DE_STATION = `${LOOKUPS}stationDetail`;

const ANSWERED = 1;
/** Too many wrong postcodes: `data.lockRemainSeconds` says for how long. */
const LOCKED = 1350200271;
/** "No pickup point information". */
const NO_STATION = 1350200278;
/** The lock the page counts down when the reply does not say how long. */
const LOCK_MS = 300_000;
/** How long a waybill without a pickup point is not asked again. */
const NO_STATION_REST_MS = 6 * 3_600_000;

export interface JAndTDeStationOptions { fetcher?: typeof fetch; userAgent?: string; signal?: AbortSignal; timeoutMs: number }

/** A German postcode, or null for anything else. */
export function jAndTDePostcode(raw: string | null | undefined): string | null {
  const postcode = (raw ?? '').trim();
  return /^\d{5}$/.test(postcode) ? postcode : null;
}

async function ask(url: string, fields: Record<string, string>, options: JAndTDeStationOptions, deadline: number): Promise<Record<string, unknown>> {
  const timestamp = String(Date.now());
  const nonce = String(Math.random());
  // The page signs the fields with their keys sorted; sent in that order, the body is what is signed.
  const body = JSON.stringify(Object.fromEntries(Object.entries({ langType: 'EN', ...fields }).sort(([a], [b]) => (a < b ? -1 : 1))));
  const { bytes } = await fetchBounded(url, { method: 'POST', signal: options.signal, body, headers: {
    Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(options.userAgent),
    langType: 'EN', appId: J_AND_T_APP_ID, timestamp, nonce, ...J_AND_T_DE.country, key: J_AND_T_SIGNING_KEY,
    sign: jAndTSignature(timestamp, nonce, body), timezone: J_AND_T_ZONE,
  } }, { provider: PROVIDER, maxBytes: J_AND_T_MAX_BYTES, redirect: 'manual', fetcher: options.fetcher,
    timeoutMs: Math.max(1, Math.floor(deadline - performance.now())) });
  const payload = readJAndTJson(J_AND_T_DE, decodeText(bytes));
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid envelope`);
  return payload;
}

/** The lock a reply states, whole seconds; the page's own countdown when it states none. */
function lockedFor(data: unknown): PointAnswer {
  const seconds = isRecord(data) ? Number(data.lockRemainSeconds) : 0;
  return { restMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : LOCK_MS };
}

/** The point's name, then its street, district, town and state in one line; '' without an address. */
export function jAndTDePoint(station: Record<string, unknown>): string {
  const street = cleanScalar(station.detailAddr, 200);
  // The street can already end with the town: whole words only, as "Ulmer Straße" does not name Ulm.
  const held = (part: string) => new RegExp(`(?<![\\p{L}\\d])${escapeRegExp(part)}(?![\\p{L}\\d])`, 'iu').test(street);
  const around = [station.area, station.city, station.province].map((part) => cleanScalar(part, 80))
    .filter((part, index, all) => part && all.indexOf(part) === index && !held(part));
  const address = [street, ...around].filter(Boolean).join(', ');
  return address ? [cleanScalar(station.stationName, 120), address].filter(Boolean).join('\n') : '';
}

/** The pickup point of a waybill for the recipient's postcode. J&T counts wrong ones and locks the waybill after a few. */
export async function readJAndTDeStation(number: string, postcode: string, options: JAndTDeStationOptions): Promise<PointAnswer> {
  const deadline = performance.now() + options.timeoutMs;
  const verified = await ask(J_AND_T_DE_VERIFY, { waybillNo: number, postCode: postcode }, options, deadline);
  if (verified.code === LOCKED) return lockedFor(verified.data);
  if (verified.code === NO_STATION) return { restMs: NO_STATION_REST_MS };
  if (verified.code !== ANSWERED) throw jAndTFailure(J_AND_T_DE, verified);
  const { data } = verified;
  if (!isRecord(data) || typeof data.verified !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid postcode check`);
  // The last wrong postcode before a lock is refused as well.
  if (!data.verified) return { refused: true, ...(data.locked === true || data.remainTimes === 0 ? lockedFor(data) : {}) };
  const accessToken = typeof data.accessToken === 'string' ? data.accessToken.trim() : '';
  if (!accessToken) throw new SchemaError(PROVIDER, `${PROVIDER} returned no token for the pickup point`);
  const answer = await ask(J_AND_T_DE_STATION, { waybillNo: number, accessToken }, options, deadline);
  if (answer.code === NO_STATION) return { restMs: NO_STATION_REST_MS };
  if (answer.code !== ANSWERED) throw jAndTFailure(J_AND_T_DE, answer);
  if (!isRecord(answer.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid pickup point`);
  checkJAndTIdentity(J_AND_T_DE, answer.data, number);
  const point = jAndTDePoint(answer.data);
  return point ? { point } : { restMs: NO_STATION_REST_MS };
}
