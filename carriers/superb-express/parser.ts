/**
 * Superb Express's tracker, `POST /site/search`. Its reply, JSON served as `text/html`, is `code` and `list`, keyed by
 * the numbers asked. Code 200 gives each number found its origin, its destination and its scans (`data`, each
 * `time` and `context`, newest first, as a list or an object of them). Code 100 lists each number with the
 * message "未查询到信息" ("no information found") in place of its scans.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { zebraSentence, zebraSigner, zebraWording } from '../360zebra/parser.js';
import { statusMap } from './status.js';

export const PROVIDER = 'Superb Express';
export const SUPERB_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const NOT_FOUND = /未查询到/;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|验证码/i;
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
// The countries the tracker names in Chinese: Superb Express carries parcels from Germany to China.
const CHINESE_COUNTRIES = new Map([['中国', 'CN'], ['中國', 'CN'], ['中国大陆', 'CN'], ['德国', 'DE'], ['德國', 'DE']]);

/** A number as the tracking page sends it: letters and digits, without spaces or the commas that separate numbers. */
export function normalizeSuperbNumber(raw: string): string {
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

function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
  const sentence = textFromHtml(row.context, 300);
  const description = zebraSentence(sentence);
  if (!description) return null;
  const local = wallClock(row.time);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const staged = classifyWording(zebraWording(sentence), 'in_transit');
  return { local_time: local, description, ...(staged.source === 'none' ? {} : { stage: staged.stage, stage_source: staged.source }) };
}

function country(name: string): Pick<CarrierResult, 'destination_country' | 'destination_country_name'> {
  if (!name) return {};
  const iso = countryCode(name) ?? CHINESE_COUNTRIES.get(name);
  return iso ? { destination_country: iso } : { destination_country_name: name };
}

/** The parcel's scans, newest first, with the stage of the newest scan the shared wording rules stage. */
export function parseSuperbReply(text: string, raw: string): CarrierResult {
  const number = normalizeSuperbNumber(raw);
  const body = reply(text);
  const code = typeof body.code === 'string' || typeof body.code === 'number' ? String(body.code) : '';
  const list = body.list;
  // One entry, for the number asked: the tracker keys its answer by the number the page sent.
  const entries = isRecord(list) ? Object.entries(list) : [];
  if (code !== '200' && code !== '100') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number (code ${clean(code, 20)})`);
  if (entries.length !== 1) {
    if (code === '100') throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number asked`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  const [key, parcel] = entries[0]!;
  if (normalizeTrackingNumber(clean(key, 64)) !== normalizeTrackingNumber(number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  if (typeof parcel === 'string') {
    if (NOT_FOUND.test(parcel)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number`);
  }
  if (code !== '200' || !isRecord(parcel)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);

  const data = parcel.data;
  const rows = Array.isArray(data) ? data : isRecord(data) ? Object.values(data) : null;
  if (!rows || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without scans`, { reason: 'listed' });
  // Newest first, as the reply lists them; its order breaks ties.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  // A row that only names a person or a phone moves nothing.
  const lead = leadingScan(events.filter((event) => zebraWording(event.description!)), statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? zebraSigner(lead!.description!) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description ?? null,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage),
    ...(signer ? { signed_by: signer } : {}),
    events,
    ...country(clean(parcel.destination, 80)),
  };
}
