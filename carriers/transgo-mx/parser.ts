/**
 * TransGo's tracker. The home page's tracking form at transgo.mx asks `api.transgo.mx/tracking/<guide>`,
 * which answers the guide's movements oldest first (`items`: the step `oder`, the status `code`, its wording
 * `text`, and `created_at` and `updated_at`), their count (`total`) and a summary (`details`). The page reads
 * the last movement's code for its progress rail and, for a delivered guide, who took it, who delivered it and
 * the origin and destination from `details` (`reception`, `delivery_person`, `origin`, `destination`). A guide it holds nothing for gets no movements and the
 * `details.info` "Records not found for provided tracking number". The reply does not repeat the guide.
 *
 * The page shows a movement's dates as they come, so a date without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'TransGo';
export const TRANSGO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// TransGo publishes no layout: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-02 09:14:22" or an ISO time, with or without seconds, fractions and an offset.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// "02/03/2026 09:14:22", day first as Mexico writes dates.
const DAY_CLOCK = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
// The tracker's summary for a guide it does not hold.
const NOT_FOUND = /records?\s+not\s+found|no\s+se\s+encontr/i;

/** The codes the page draws on its progress rail, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** TransGo's map: the page's codes. The shared rules read a movement's wording first. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code) : undefined), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A TransGo guide, upper case and without spaces. */
export function normalizeTransgoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A movement's date: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const raw = text(value, 40);
  const iso = ISO_CLOCK.exec(raw);
  const day = iso ? null : DAY_CLOCK.exec(raw);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : day ? [day[3], day[2], day[1], day[4], day[5], day[6]] : null;
  if (!parts) return null;
  const [year, month, date, hour, minute] = parts.slice(0, 5).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, date, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const wall = `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:${parts[5] ?? '00'}`;
  if (iso?.[7]) {
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** A movement's stage: its wording by the shared rules, else the page's code. */
function stageOf(description: string, code: string): { stage: Stage; source: string } | null {
  const worded = classifyWording(description, 'in_transit');
  if (worded.source !== 'none') return { stage: worded.stage, source: worded.source };
  const mapped = code ? CODES.get(code) : undefined;
  return mapped ? { stage: mapped, source: 'carrier_map' } : null;
}

/** The guide's movements newest first, staged by their wording or code, with the summary's destination and, once delivered, who took it and who brought it. */
export function parseTransgoReply(body: string, raw: string): CarrierResult {
  normalizeTransgoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const items: unknown = isRecord(reply) ? reply.items : undefined;
  if (!isRecord(reply) || !Array.isArray(items) || items.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of movements`);
  }
  if (!items.length) {
    const info = isRecord(reply.details) ? text(reply.details.info, 200) : '';
    if (NOT_FOUND.test(info)) throw new NotFoundError(PROVIDER);
    // No movements without the tracker's not-found summary is a reply the page does not explain.
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without movements or a reason`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // Oldest first in the reply: reversed, so that the stable sort keeps a later movement ahead of an earlier one at the same time.
  for (const item of [...(items as unknown[])].reverse()) {
    if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement`);
    const description = text(item.text, 300);
    if (!description) continue;
    const when = readClock(item.created_at ?? item.updated_at);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid movement date`);
    const code = text(item.code, 20).toUpperCase();
    const key = JSON.stringify([when, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = stageOf(description, code);
    events.push({ ...when, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const details = isRecord(reply.details) ? reply.details : {};
  const destination = cleanScalar(details.destination, 120);
  // The page names both for a delivered guide.
  const signer = stage === 'delivered' ? cleanScalar(details.reception, 120) : '';
  const courier = stage === 'delivered' ? cleanScalar(details.delivery_person, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(courier ? { courier_name: courier } : {}),
    events,
  };
}
