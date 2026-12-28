import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent } from '../../core/result/index.js';
import type { StepContext } from '../../core/runner/index.js';
import { firstAttemptMs } from '../../core/runner/networkRetry.js';
import { paused } from '../../core/runner/pause.js';
import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { withoutJAndTGermanyNeighbour } from '../j-and-t-de/copies.js';

// The rtb56 tracking platform Shenzhen forwarders run their trackers on. Each
// forwarder has its own host; the request and the reply are the same.

// One parcel's reply is a few kilobytes.
export const RTB56_MAX_BYTES = 512 * 1024;
export const RTB56_REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const OFFSET = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;
// A tenant's own codes can number its milestones after its letters.
const CODE = /^[A-Z]{1,8}\d{0,3}$/;
const MAX_ROWS = 500;
// Four to six digits standing alone in a place are a postcode.
const POSTCODE_RUN = /(^|[^\p{L}\p{N}])\d{4,6}(?![\p{L}\p{N}])/gu;
// The same at either end of a part of a place, beside its town, with the two letters that close a Dutch one before it.
const TRAILING_POSTCODE = /^(\s*)(.*\p{L}.*?)[\s-]+(\d{4,6}(?:-\d{3,4})?)(\s*)$/u;
const LEADING_POSTCODE = /^(\s*)(\d{4} [A-Z]{2}(?=\s)|\d{4,6}(?:-\d{3,4})?)[\s-]+(.*\p{L}.*?)(\s*)$/u;
// Who took a delivered parcel, as a delivery line can name them.
const RECEIVER = /\s*[,;:.\-–]?\s*\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by|signatory|signature)\b.*$/i;
// The name in it, up to the next clause or sentence, whose full stop follows a word and no initial or title.
const SIGNER = /\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by\s*:?|(?:signatory|signature)\s*:)\s*(\p{L}.*?)\s*(?:[,;|，；。]|(?<=\p{L}{4})\.\s|\.?$)/iu;
// The neighbour J&T Express Germany's delivery, copied in German, names.
const NEIGHBOUR = /\bDer Name des Nachbarn ist\s*【([^】]*)/u;
// A signature noted without a name.
const NO_SIGNER = /^(?:ok|signed|signature|delivered|none|null|n\/?a|unknown|已?签收)$/i;
// USPS's sentence after its status, past an arrow: "Delivered, In/At Mailbox -> Your item was delivered in or at the
// mailbox at 10:50 am on June 24, 2026 in SAMPLE CITY, NY 09999."
const SENTENCE = /\s+->\s[\s\S]*$/;

/** The page's request for one number: `param` the JSON of its query, `key` the Base64 of that text's MD5 in hexadecimal. */
export function rtb56LookupUrl(api: string, callback: string, number: string): string {
  const param = JSON.stringify({ sp: '', nums: [number] });
  const key = Buffer.from(createHash('md5').update(param).digest('hex')).toString('base64');
  const query = new URLSearchParams({ callbackparam: callback, method: 'track', key, param });
  return `${api}?${query}`;
}

/** The reply's JSON, in the callback the request named or bare. */
export function rtb56Json(body: string, callback: string, provider: string): unknown {
  const jsonp = new RegExp(`^\\s*${callback}\\(([\\s\\S]*)\\)\\s*;?\\s*$`);
  try {
    return JSON.parse(jsonp.exec(body)?.[1] ?? body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
  }
}

/** A tenant too busy to look, "The service is busy, please try again later": it says nothing about the parcel. */
export class Rtb56BusyError extends IndeterminateError {}
const BUSY_PAUSE_MS = 2_000;
const BUSY_RETRIES = 2;
/** The time a request after a pause needs: a tenant answers within a second or two. */
const BUSY_ANSWER_MS = 2_000;

/**
 * `read`, sent again while the tenant is busy, as it asks. It is so in spells of a second or a few, whatever the
 * lookup's own pace, so up to two more requests follow, each after a pause, when the time left is enough for an
 * answer. Every request gets half of that time, which leaves the other half for the retry after one that hangs.
 */
export async function pastRtb56Busy<T>({ signal, remainingMs }: Pick<StepContext, 'signal' | 'remainingMs'>,
  read: (timeoutMs: number) => Promise<T>): Promise<T> {
  const started = performance.now();
  const left = () => remainingMs - (performance.now() - started);
  for (let retries = BUSY_RETRIES; ; retries -= 1) {
    try {
      return await read(firstAttemptMs(left()));
    } catch (error) {
      if (!(error instanceof Rtb56BusyError) || retries === 0 || left() < BUSY_PAUSE_MS + BUSY_ANSWER_MS
        || !await paused(BUSY_PAUSE_MS, signal)) throw error;
    }
  }
}

/** An optional text field; anything but a string is a changed reply. */
export function rtb56Text(row: Record<string, unknown>, key: string, provider: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * The entry of a `Service.ashx` reply for the whole number asked, and its
 * scans. A number the tracker does not know gets `success` 0 and its "No query
 * to track information" message.
 */
export function rtb56Entry(payload: unknown, number: string, provider: string): { item: Record<string, unknown>; rows: unknown[] } {
  if (!isRecord(payload)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  if (payload.success === 0) {
    const message = `${rtb56Text(payload, 'enmessage', provider, 200)} ${rtb56Text(payload, 'cnmessage', provider, 200)}`;
    if (/No query to track information|未查询到轨迹信息/i.test(message)) throw new NotFoundError(provider, `${provider} has no parcel under this number`);
    // The answer to a lookup whose key does not match its request.
    if (/Parameter error|参数错误/i.test(message)) throw new SchemaError(provider, `${provider} refused the lookup request`);
    if (/service is busy|服务忙/i.test(message)) throw new Rtb56BusyError(provider, `${provider} is too busy to look`);
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  }
  if (payload.success !== 1 || !Array.isArray(payload.data)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  const bound = payload.data.filter((item: unknown) => isRecord(item) && typeof item.server_hawbcode === 'string'
    && normalizeTrackingNumber(item.server_hawbcode) === number) as Record<string, unknown>[];
  // An answer without the parcel asked, about other parcels or several under the number, says nothing sure about it.
  if (!bound.length) throw new IndeterminateError(provider, `${provider} did not answer for the parcel asked`);
  if (bound.length > 1) throw new IndeterminateError(provider, `${provider} holds several parcels under the number`);
  const item = bound[0]!;
  const rows = item.details;
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned a parcel with invalid scans`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);
  return { item, rows };
}

/** A scan's wall clock to the second, and its instant when the scan states a valid offset. */
export function rtb56Clock(row: Record<string, unknown>, provider: string): { local: string; instant?: { iso: string; timestamp: number } } {
  const match = CLOCK.exec(rtb56Text(row, 'track_occur_date', provider, 40));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  }
  const offset = rtb56Text(row, 'gmt_offset', provider, 16);
  const instant = OFFSET.test(offset) ? explicitOffsetTime(`${local}${offset}`) : null;
  return instant ? { local, instant } : { local };
}

/** A place with a postcode as a part of its own, after its town: "LOS ANGELES, CA 90001" is "LOS ANGELES, CA, 90001". */
function placeWithPostcode(place: string): string {
  return place.split(',').map((part) => part.replace(TRAILING_POSTCODE, '$1$2, $3$4').replace(LEADING_POSTCODE, '$1$3, $2$4')).join(',');
}

/** A place's text; a placeholder such as "--" names none. */
function placeText(text: string): string {
  const place = clean(text, 120).replace(/^[\s,;:]+|[\s,;:]+$/g, '');
  return /[\p{L}\p{N}]/u.test(place) ? place : '';
}

/**
 * A scan's wording as the carrier writes it, and its place with its postcode. `bare` holds the
 * wording without whoever took a delivered parcel, which its stage is read from, and the place
 * without postcodes: together they tell a repeated row.
 */
export function rtb56Wording(row: Record<string, unknown>, provider: string):
  { description: string; location: string; bare: { description: string; location: string } } {
  const wording = rtb56Text(row, 'track_description_en', provider) || rtb56Text(row, 'track_description', provider);
  const place = rtb56Text(row, 'track_location', provider, 120);
  return { description: wording, location: placeText(placeWithPostcode(place)), bare: {
    description: clean(/^delivered\b/i.test(wording) ? wording.replace(RECEIVER, '') : withoutJAndTGermanyNeighbour(wording), 300),
    location: placeText(place.replace(POSTCODE_RUN, '$1')) } };
}

/**
 * Who took a delivered parcel, as `signed_by`: the reply's `signatory_name`, else whoever the
 * delivery's own words name, J&T Express Germany's neighbour included. A number, a tick or
 * "Signed" names nobody.
 */
export function rtb56SignedBy(item: Record<string, unknown>, events: readonly CarrierEvent[], stage: Stage | undefined): { signed_by?: string } {
  if (stage !== 'delivered') return {};
  const words = events.find((event) => event.stage === 'delivered')?.description ?? '';
  const name = [cleanScalar(item.signatory_name, 120), NEIGHBOUR.exec(words)?.[1], SIGNER.exec(words)?.[1]]
    .map((value) => clean(value, 120)).find((value) => /\p{L}/u.test(value) && !NO_SIGNER.test(value));
  return name ? { signed_by: name } : {};
}

/** A scan with USPS's status alone as its wording, and the whole text when USPS's sentence follows the status. */
function withoutSentence(row: Record<string, unknown>, provider: string): { status: Record<string, unknown>; whole: string } {
  const text = (key: string) => rtb56Text(row, key, provider, 1000);
  const whole = text('track_description_en') || text('track_description');
  return { whole: SENTENCE.test(whole) ? whole : '', status: { ...row,
    track_description_en: text('track_description_en').replace(SENTENCE, ''), track_description: text('track_description').replace(SENTENCE, '') } };
}

/**
 * A parcel's scans, newest first. With `offsets`, a scan whose place states
 * its offset gets its instant; any other scan keeps its wall clock. Some
 * tenants state China's offset for scans at the destination too, so a tenant
 * whose offsets were not seen to follow the scan's place keeps wall clocks,
 * and a tenant that believes some rows' offsets and not others' passes the
 * test of a row in place of `true`.
 * With `zone`, a scan it `dates` that states no offset is dated on the
 * tenant's own clock, `carrier` its basis, unless that would date it after
 * `readAt`; it keeps its wall clock beside the instant.
 * With `codes`, a scan keeps its `track_code`, which the stage is asked with,
 * and a row without a code repeating a coded scan's Chinese wording at its
 * clock and place is that scan relayed.
 * With `sentences`, a scan's wording is USPS's status alone, and the text with
 * the sentence USPS writes after it the scan's `original_description`.
 * The tracker orders the scans by their wall clocks, whatever their offsets;
 * when every scan has an instant they are ordered by it, equal ones in the
 * tracker's order. A row without wording says nothing, and a repeated one is
 * read once, in its fuller words.
 */
export function rtb56Scans(rows: unknown[], provider: string, stage: (wording: string, code: string) => ClassifiedWording | null,
  { offsets, codes = false, sentences = false, zone }: { offsets: boolean | ((row: Record<string, unknown>) => boolean); codes?: boolean; sentences?: boolean;
    zone?: { name: string; readAt: number; dates: (row: Record<string, unknown>) => boolean } }): CarrierEvent[] {
  const read = rows.flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const clock = rtb56Clock(row, provider);
    const instant = (typeof offsets === 'function' ? offsets(row) : offsets) ? clock.instant : undefined;
    const { status, whole } = sentences ? withoutSentence(row, provider) : { status: row, whole: '' };
    const { description, location, bare } = rtb56Wording(status, provider);
    if (!description) return [];
    const code = codes ? rtb56Text(row, 'track_code', provider, 16).toUpperCase() : '';
    if (code && !CODE.test(code)) throw new SchemaError(provider, `${provider} returned an invalid scan code`);
    const sourceWording = rtb56Text(status, 'track_description', provider) || rtb56Text(status, 'track_description_en', provider);
    const twin = JSON.stringify([instant?.iso ?? clock.local, bare.location, sourceWording]);
    const dated = !instant && zone?.dates(row) ? firstOccurrence(DateTime.fromISO(clock.local, { zone: zone.name })) : null;
    const tenant = dated && dated.toMillis() <= zone!.readAt + CLOCK_SKEW_MS
      ? { iso: dated.toISO({ suppressMilliseconds: true })!, timestamp: dated.toMillis() } : undefined;
    return [{ local: clock.local, instant, tenant, description, location, bare, whole, code, twin }];
  });
  const coded = new Set(read.filter((scan) => scan.code).map((scan) => scan.twin));
  const seen = new Map<string, CarrierEvent>();
  const scans: { event: CarrierEvent; at: number | null; index: number }[] = [];
  for (const { local, instant, tenant, description, location, bare, whole, code, twin } of read) {
    if (!code && coded.has(twin)) continue;
    const key = JSON.stringify([instant?.iso ?? local, bare.location, bare.description, code]);
    const told = seen.get(key);
    if (told) {
      if (description.length > told.description!.length) told.description = description;
      if (location.length > (told.location ?? '').length) told.location = location;
      continue;
    }
    const staged = stage(bare.description, code);
    const event: CarrierEvent = {
      // A scan without its place's offset keeps its wall clock.
      ...(instant ? { time: instant.iso } : tenant ? { time: tenant.iso, local_time: local, time_zone: zone!.name, time_zone_basis: 'carrier' } : { local_time: local }),
      ...(location ? { location } : {}),
      description,
      ...(whole ? { original_description: whole } : {}),
      ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    seen.set(key, event);
    scans.push({ at: (instant ?? tenant)?.timestamp ?? null, index: scans.length, event });
  }
  if (!scans.length) throw new NoHistoryError(provider);
  if (scans.every((scan) => scan.at !== null)) scans.sort((left, right) => right.at! - left.at! || left.index - right.index);
  return scans.map((scan) => scan.event);
}
