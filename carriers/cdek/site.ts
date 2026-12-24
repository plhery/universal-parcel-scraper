import { ChallengeError, IndeterminateError, NotFoundError, NoHistoryError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean, parseJsonBytes, type TrawlScrapeResponse } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { isRecord } from '../../core/types.js';
import { cdekCollected, cdekReturn, cdekTariffDay, PROVIDER } from './parser.js';
import { cdekStage } from './status.js';

/** The tracker on CDEK's site, which its page asks for the order in its address. */
export const CDEK_SITE_API = 'https://www.cdek.ru/api-site/track/info/';

const MAX_MILESTONES = 50;
const MAX_ROWS = 500;
const MAX_EVENTS = 200;
const CODE = /^[A-Z][A-Z0-9_]{0,59}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The site's form of an order the app's service does not know, or null. An
 * order CDEK handles in Kazakhstan is numbered `AK-` and nine digits; the
 * number arrives here without its hyphen, and the site wants it back.
 */
export function cdekSiteOrder(number: string): string | null {
  const digits = /^AK(\d{9})$/.exec(number)?.[1];
  return digits ? `AK-${digits}` : null;
}

/** The site's tracking page for an order. */
export function cdekSitePage(order: string): string {
  return `https://www.cdek.ru/ru/tracking/?order_id=${order}`;
}

/** The request the page makes for that order, exactly as its script writes it. */
export function cdekSiteRequest(order: string): string {
  return `${CDEK_SITE_API}?track=${order}&locale=ru&token=&phone=`;
}

function day(value: unknown): string | null {
  const parts = typeof value === 'string' ? DAY.exec(value) : null;
  if (!parts) return null;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
  return date.getUTCDate() === Number(parts[3]) && date.getUTCMonth() === Number(parts[2]) - 1 ? value as string : null;
}

interface Scan { readonly event: CarrierEvent; readonly day: string; readonly index: number }

/**
 * The site tracker's reply for one order, `{success, code, error, data}`: the
 * order's number as the site writes it, its milestones in order, each with a
 * code, Russian wording, a day and whether the order has reached it, and the
 * scans within each milestone grouped by the city they happened in, with their
 * day alone. Milestones the order has not reached are left out. A milestone
 * without scans is an event of its own; when it is the order's current status,
 * the reply also gives the instant it was set, which the event takes. The
 * recipient's initials and address are read, the address also as the pickup
 * point when it is the office the order waits at. Phones and weights are not.
 */
export function parseCdekSite(payload: unknown, order: string): CarrierResult {
  if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data)) throw new SchemaError(PROVIDER, 'CDEK’s site returned an unexpected reply');
  const data = payload.data;
  if (typeof data.type !== 'string') throw new SchemaError(PROVIDER, 'CDEK’s site returned an unexpected reply');
  if (data.type !== 'CDEK') throw new IndeterminateError(PROVIDER, 'CDEK’s site answered with tracking from another service');
  if (data.orderNumber !== order) throw new SchemaError(PROVIDER, 'CDEK’s site answered for a different order');
  const milestones = data.statuses;
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid order history');
  const current = isRecord(data.status) ? data.status : {};
  const currentCode = clean(current.code, 60);
  const currentAt = explicitOffsetTime(current.timestamp);

  const scans: Scan[] = [];
  const seen = new Set<string>();
  let rows = 0;
  const keep = (code: string, wording: unknown, date: unknown, place: string, at?: string) => {
    if (!CODE.test(code)) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid status code');
    const scanDay = day(date);
    if (!scanDay) throw new SchemaError(PROVIDER, 'CDEK’s site returned a scan without its day');
    const stage = cdekStage(code);
    const event: CarrierEvent = { ...(at ? { time: at } : { local_time: scanDay }), description: clean(wording, 300) || code,
      provider_code: code, ...(place ? { location: place } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push({ event, day: scanDay, index: rows });
  };
  for (const milestone of milestones) {
    if (!isRecord(milestone)) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid milestone');
    if (milestone.completed !== true) continue;
    const code = clean(milestone.code, 60);
    const cities = milestone.items ?? [];
    if (!Array.isArray(cities)) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid milestone');
    let inside = 0;
    for (const city of cities) {
      if (!isRecord(city) || !Array.isArray(city.statuses)) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid city in its history');
      // The city's name; a scan before the order reached CDEK has none.
      const place = clean(city.name, 120);
      for (const row of city.statuses) {
        if (!isRecord(row) || ++rows > MAX_ROWS) throw new SchemaError(PROVIDER, 'CDEK’s site returned an invalid scan');
        keep(clean(row.code, 60), row.name, row.date, place);
        inside += 1;
      }
    }
    // A milestone without scans is the event itself, at the instant the reply gives the current status.
    if (!inside) {
      rows += 1;
      const at = code === currentCode && currentAt && current.date === milestone.date ? currentAt.iso : undefined;
      keep(code, milestone.name, milestone.date, '', at);
    }
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  // Newest first; the reply lists them oldest first, so a day's scans keep its order, reversed.
  scans.sort((left, right) => right.day.localeCompare(left.day) || right.index - left.index);
  const events = scans.map(scan => scan.event);
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const receiver = isRecord(data.receiver) ? data.receiver : {};
  const initials = clean(receiver.initials, 120);
  const address = isRecord(receiver.address) ? clean(receiver.address.title, 300) : '';
  const country = isRecord(receiver.address) && isRecord(receiver.address.country) ? countryCode(receiver.address.country.code) : null;
  const collected = isRecord(receiver.address) && isRecord(receiver.address.office) && cdekCollected(events);

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time! }),
    expected_delivery: cdekTariffDay(events, data.tariffDeliveryDate, (event) => scans.find((scan) => scan.event === event)?.day),
    ...unreadEstimates({ deliveryAgreementDate: data.deliveryAgreementDate }),
    ...(stage === 'delivered' && newest.time ? { delivered_at: newest.time } : {}),
    ...(initials ? { receiver_name: initials } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(address && collected ? { pickup_point: address } : {}),
    ...collectByDay(stage, data.storageDateEnd),
    ...cdekReturn(stage, data.notes),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/**
 * The page's own request for the order, as TRAWL's browser captured it. A
 * number the site does not know gets HTTP 404 with the site's code; a refusal
 * by its bot check or a rate limit comes without a body.
 */
export function readCdekSite(page: TrawlScrapeResponse, order: string): CarrierResult {
  const reply = page.capturedResponses.filter(entry => entry.url === cdekSiteRequest(order)).at(-1);
  if (!reply) throw new ChallengeError(PROVIDER, 'CDEK’s site page did not ask for the order');
  if (reply.status === 403) throw new ChallengeError(PROVIDER, 'CDEK’s site refused the browser’s request');
  if (reply.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(reply.headers['retry-after'], { dates: false, maxDigits: 6 }));
  if (reply.error || reply.truncated || reply.base64Encoded || reply.body === null || ![200, 404].includes(reply.status)) {
    throw new TransportError(PROVIDER, `CDEK’s site tracker answered HTTP ${reply.status} without a readable reply`);
  }
  let payload: unknown;
  try { payload = parseJsonBytes(new TextEncoder().encode(reply.body), PROVIDER); }
  catch (cause) { throw new SchemaError(PROVIDER, 'CDEK’s site returned invalid tracking JSON', { cause }); }
  if (reply.status === 200) return parseCdekSite(payload, order);
  // Only the site's own notice is a missing order.
  if (isRecord(payload) && payload.success === false && Array.isArray(payload.error)
    && payload.error.some(error => isRecord(error) && error.code === 'cant_determine_order')) throw new NotFoundError(PROVIDER);
  throw new TransportError(PROVIDER, 'CDEK’s site tracker answered HTTP 404 without its notice');
}
