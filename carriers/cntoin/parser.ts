/**
 * CNTOIN's tracker at www.cntoin.com, which runs FIRST LINE's tracker software (../first-line/trackQuery.ts) on its home
 * page. Its lookup answers JSON: `status` and, in `data`, the page's HTML. A `list` block holds one parcel: the waybill
 * (运单号), the number CNTOIN passes it on under (转单号), its destination (目的地), the times it was ordered (下单时间),
 * received (收货时间) and signed for (签收时间), then its rows, each a time, an area and the wording. A number without
 * a trace has the number and 没有查询到轨迹信息 in their place.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import type { TrackQuerySite } from '../first-line/trackQuery.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { cntoinStage, statusMap } from './status.js';

export const PROVIDER = 'CNTOIN';
// A long history is a few kilobytes; the page is about eight.
export const CNTOIN_MAX_BYTES = 256 * 1024;
const NUMBER = /^B\d{9,10}$/;
// The lookup's address, as the page's script holds it, signed for the page's session.
const LOOKUP = /query\.php\?meter=track_query&nonce=[A-Za-z0-9]{8,64}&timestamp=\d{9,12}&yztype=[a-z]{0,16}&sign=[0-9a-f]{40}(?=['&])/;
// Bot checks a CDN or firewall could put in place of the page.
const CHALLENGE = /acw_sc__v2|aliyun_waf|_____tmd_____|<title>\s*(?:Just a moment|Attention Required|Access Denied|滑动验证|验证码)|_cf_chl_opt|cf-turnstile|g-recaptcha|hcaptcha/i;
// The answer to a lookup without the page's session cookies, or with a spent signature.
const SESSION_REFUSED = /身份验证失败/;
const NO_TRACE = /^([A-Z0-9]+)[：:]\s*没有查询到轨迹信息$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
/** CNTOIN's own warehouse at the airport the parcel leaves China from, by its number: an area, not a town. */
const AIRPORT_WAREHOUSE = /^机场仓库\d*$/;
const CHINA_ZONE = 'Asia/Shanghai';
const MAX_ROWS = 300;

/** CNTOIN's tracker, which answers plain HTTP only, and the cookies of the session it opens. */
export const CNTOIN_SITE: TrackQuerySite = {
  provider: PROVIDER, origin: 'http://www.cntoin.com', page: '', field: 'query_number', lookup: LOOKUP,
  cookies: ['PHPSESSID', 'tokenc'], challenge: CHALLENGE, maxBytes: CNTOIN_MAX_BYTES,
};

/** A CNTOIN waybill: B and nine digits, as its page's example, or ten. */
export function normalizeCntoinNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CNTOIN waybills are B and nine or ten digits');
  return number;
}

function payloadOf(body: string): string {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'CNTOIN answered with a browser check');
    throw new SchemaError(PROVIDER, 'CNTOIN returned a reply that is not JSON', { cause });
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, 'CNTOIN returned an invalid reply');
  if (reply.status === 'success' && typeof reply.data === 'string') return reply.data;
  if (typeof reply.errmsg === 'string' && SESSION_REFUSED.test(reply.errmsg)) {
    throw new IndeterminateError(PROVIDER, 'CNTOIN refused the lookup’s session', { reason: 'session_rejected' });
  }
  throw new IndeterminateError(PROVIDER, 'CNTOIN did not complete the lookup');
}

/** The cells of each `tbody` line of one part of the block. */
function lines(block: string, part: string): string[][] {
  const at = block.indexOf(`<div class="${part}">`);
  if (at < 0) return [];
  const end = block.indexOf('</div>', at);
  return [...block.slice(at, end < 0 ? undefined : end).matchAll(/<dl class="tbody">(.*?)<\/dl>/gs)]
    .map((line) => [...line[1]!.matchAll(/<dd[^>]*>(.*?)<\/dd>/gs)].map((cell) => textFromHtml(cell[1]!.replace(/<br\s*\/?>/gi, ' '), 500)));
}

function wallClock(cell: string): string {
  const clock = CLOCK.exec(cell);
  const local = clock ? `${clock[1]}T${clock[2]}` : '';
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  const read = DateTime.fromISO(local, { zone: 'UTC' });
  if (!clock || !read.isValid || read.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, 'CNTOIN returned an invalid row time');
  return local;
}

/** A row. The warehouse's own are on Beijing's clock; the others keep the wall clock of their place. */
function eventOf(cells: string[]): CarrierEvent {
  if (cells.length !== 3 || !cells[2]) throw new SchemaError(PROVIDER, 'CNTOIN returned a row of another layout');
  const [written, area, description] = cells as [string, string, string];
  const local = wallClock(written);
  const warehouse = AIRPORT_WAREHOUSE.test(area);
  const staged = cntoinStage(description);
  return {
    ...(warehouse ? { time: firstOccurrence(DateTime.fromISO(local, { zone: CHINA_ZONE })).toISO({ suppressMilliseconds: true })! } : { local_time: local }),
    description,
    ...(area && !warehouse ? { location: area } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** The reply of `query.php?meter=track_query`, the lookup CNTOIN's page makes, for one waybill. */
export function parseCntoin(body: string, raw: string): CarrierResult {
  const number = normalizeCntoinNumber(raw);
  const blocks = payloadOf(body).split('<div class="list">').slice(1);
  if (blocks.length !== 1) throw new SchemaError(PROVIDER, 'CNTOIN did not return one parcel');
  const block = blocks[0]!;

  const notice = /<div class="errmsg">(.*?)<\/div>/s.exec(block);
  if (notice) {
    if (NO_TRACE.exec(textFromHtml(notice[1], 200))?.[1] !== number) throw new IndeterminateError(PROVIDER, 'CNTOIN did not complete the lookup');
    throw new NoHistoryError(PROVIDER, 'CNTOIN shows nothing for the waybill', { reason: 'portal_not_found' });
  }
  const info = lines(block, 'info');
  if (info.length !== 1 || info[0]!.length !== 6) throw new SchemaError(PROVIDER, 'CNTOIN returned a parcel of another layout');
  const [waybill, transfer, destination, , , signed] = info[0] as [string, string, string, string, string, string];
  if (normalizeTrackingNumber(waybill) !== number) throw new IndeterminateError(PROVIDER, 'CNTOIN answered for another waybill');

  const rows = lines(block, 'track');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'CNTOIN returned an oversized history');
  if (!rows.length) throw new NoHistoryError(PROVIDER, 'CNTOIN has no rows for the waybill yet', { reason: 'listed' });
  const listed = rows.map(eventOf);
  const first = rows[0]![0]!, last = rows.at(-1)![0]!;
  // Newest first, whichever way the tracker lists them.
  const events = first < last ? listed.reverse() : listed;
  // A sign-off time ends the parcel; an empty date the tracker could write in its place does not.
  const delivered = CLOCK.test(signed) && signed >= (first < last ? first : last);

  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  const country = chineseCountryCode(destination);
  const onward = normalizeTrackingNumber(transfer);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    // The reply names no delivery company for it, so the hand-off goes by the number's own rules.
    ...(/^[A-Z0-9]{4,40}$/.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
