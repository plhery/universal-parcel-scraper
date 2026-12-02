/**
 * Four Seasons Fly's tracker, `POST /tracking/query0506.json`. Its reply is `code` and `content`, one entry per
 * number asked: the parcel's own number (`trackNumber`) and its line's (`frtTrackNumber`), a status code, the
 * destination country and the scans (`trackNodes`, each `nodeTime` and `node`, newest first). A number it holds
 * nothing for is an entry of status `ERROR_TRACKING` without numbers ("查询不到"). Code `-1` asks for the page's
 * jigsaw, with the position the jigsaw expects in `msg`; any other code is the page's "查询追踪信息失败".
 */
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { fourSeasonsStage, statusMap } from './status.js';

export const PROVIDER = 'Four Seasons Fly';
export const FOUR_SEASONS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const NOT_FOUND = 'ERROR_TRACKING';
// The jigsaw's position, `x_y`, as the server keeps it for the session: `null_null` before it drew one.
const ANSWER = /^(?:null|\d{1,4})_(?:null|\d{1,4})$/;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|验证码/i;
const CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

/** A number as the tracking page sends it: letters, digits and hyphens, without spaces. */
export function normalizeFourSeasonsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 60 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!/^[A-Z0-9-]{6,40}$/.test(number) || !/\d/.test(number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are six to forty letters and digits`);
  }
  return number;
}

function reply(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(parsed)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return parsed;
}

/** The position a code `-1` reply gives the jigsaw, which the page sends back as `drawRand`; null for any other reply. */
export function fourSeasonsJigsawAnswer(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || String(parsed.code) !== '-1' || typeof parsed.msg !== 'string') return null;
  return ANSWER.test(parsed.msg) ? parsed.msg : null;
}

/** A scan's wall clock, `2024-03-14 16:42:05`, checked as a real date and time. */
function wallClock(value: unknown): string | null {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${match[6] ?? '00'}`;
}

function scan(when: unknown, wording: unknown): CarrierEvent | null {
  const description = textFromHtml(wording, 300);
  if (!description) return null;
  const local = wallClock(when);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const staged = classifyWording(description, 'in_transit');
  return { local_time: local, description, ...(staged.source === 'none' ? {} : { stage: staged.stage, stage_source: staged.source }) };
}

/** The line's number, when it is not the number asked; its carrier only when one carrier's high-confidence rule claims it. */
function handoff(line: string, asked: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (!/^[A-Z0-9]{4,40}$/.test(line) || !/\d/.test(line) || line === asked) return {};
  const detected = detectCarrierMatch(line);
  return detected.confidence === 'high' && (detected.carrier as string) !== 'four-seasons-fly'
    ? { delivery_carrier: detected.carrier, delivery_tracking_number: line }
    : { delivery_tracking_number: line };
}

/** The parcel's scans, newest first, with the stage of its status code. */
export function parseFourSeasonsReply(text: string, raw: string): CarrierResult {
  const number = normalizeFourSeasonsNumber(raw);
  const body = reply(text);
  const code = typeof body.code === 'string' || typeof body.code === 'number' ? String(body.code) : '';
  if (code === '-1') throw new ChallengeError(PROVIDER, `${PROVIDER} asked for its jigsaw`);
  if (code !== '0') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number (code ${clean(code, 20)})`);
  const content = body.content;
  if (!Array.isArray(content) || content.length !== 1 || !isRecord(content[0])) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  const parcel = content[0];
  const status = clean(parcel.status, 40);
  if (status === NOT_FOUND) throw new NotFoundError(PROVIDER);

  // The entry must name the number asked: the parcel's own, its line's or the shipper's order number.
  const asked = normalizeTrackingNumber(number);
  const own = normalizeTrackingNumber(clean(parcel.trackNumber, 64));
  const line = normalizeTrackingNumber(clean(parcel.frtTrackNumber, 64));
  const order = normalizeTrackingNumber(clean(parcel.customerOrderNo, 64));
  if (![own, line, order].includes(asked)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const nodes = parcel.trackNodes ?? [];
  if (!Array.isArray(nodes) || nodes.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const node of nodes) {
    if (!isRecord(node)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const event = scan(node.nodeTime, node.node);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  // A parcel listed without its scans still shows its newest one.
  if (!events.length && parcel.nearestNodeTime != null) {
    const nearest = scan(parcel.nearestNodeTime, parcel.nearestNode);
    if (nearest) events.push(nearest);
  }

  const coded = fourSeasonsStage(status);
  if (!events.length && !coded) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without scans`, { reason: 'listed' });
  // Newest first, as the reply lists them; its order breaks ties.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0];
  // A delivery the status code states stands; otherwise the newest scan with a stage is more precise than
  // "collected" or "in transit", and the code leads only when no scan has one.
  const lead = coded === 'delivered' ? undefined : leadingScan(events, statusMap);
  const stage = (lead?.stage as Stage | undefined) ?? coded;
  const source = lead?.stage ? lead.stage_source ?? 'carrier_map' : 'carrier_map';
  const destination = clean(parcel.destinationCountry, 80);
  const iso = destination ? countryCode(destination) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest?.description ?? null,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    events,
    ...(events.length ? {} : { summary_only: true }),
    ...(iso ? { destination_country: iso } : destination ? { destination_country_name: destination } : {}),
    ...handoff(line, asked),
  };
}
