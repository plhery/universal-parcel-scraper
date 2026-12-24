/**
 * 安宇运通's tracking page, ayyt56.com/trank.html, asks the lookup its script names on a bare address:
 * `GET http://106.13.216.234:5553/api/track/GetTrackDetailByP?tracking_number=<number>&token=<site token>`. The lookup
 * answers `{Code, Msg, Data}`: code 1 with one waybill per number in `Data`, each with its number (`number`), its
 * transfer number (`oriNumber`, 转单号 on the page), its destination (`destCountry`), its latest state (`newTrack`) and
 * its rows in `events` (`time`, `content`, `en_content`); code 0 with `未查询到此单号的轨迹数据` for a number it does not hold.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'Anyu Yuntong International Logistics';
export const ANYU_YUNTONG_MAX_BYTES = 512 * 1024;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;
// The page splits several numbers on commas; taken here as one of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-12 15:20:00", or with slashes or a T; seconds and a fraction optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
// The lookup's wording for a number it does not hold.
const NOT_HELD = /未查询到此单号/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A 安宇运通 number, upper case and without spaces. */
export function normalizeAnyuYuntongNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock; the reply gives no zone. */
function clock(value: unknown): string {
  const match = CLOCK.exec(text(value, 48));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/** The lookup's reply for one number: the waybill's rows newest first, on their wall clocks. */
export function parseAnyuYuntongReply(body: string, raw: string): CarrierResult {
  const number = normalizeAnyuYuntongNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('Code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = Number(reply.Code);
  if (code === 0 && NOT_HELD.test(text(reply.Msg, 200))) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  // The page draws only code 1 and shows any other answer as nothing found, whatever its message.
  if (code !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const waybills = reply.Data;
  if (!Array.isArray(waybills) || waybills.length > MAX_WAYBILLS || !waybills.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid waybills`);
  }
  // Each waybill names its own number and its transfer number; only one named with the number asked is read.
  const waybill = waybills.find((entry) => [entry.number, entry.oriNumber].some((value) => squeeze(text(value, 64)) === number));
  if (!waybill) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not answer for this number`);
  const rows = waybill.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const chinese = text(row.content, 500);
    const english = text(row.en_content, 500);
    // The page shows the English wording and the Chinese one side by side.
    const description = english && chinese && english !== chinese ? `${english} / ${chinese}` : english || chinese;
    if (!description) continue;
    const local = clock(row.time);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const byEnglish = english ? classifyWording(english, 'in_transit') : undefined;
    const worded = byEnglish && byEnglish.source !== 'none' ? byEnglish : classifyWording(chinese || english, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // A waybill the lookup holds with no row yet.
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the lookup lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const destination = chineseCountryCode(text(waybill.destCountry, 80));
  const onward = squeeze(text(waybill.oriNumber, 64));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(NUMBER.test(onward) && onward !== number && onward !== squeeze(text(waybill.number, 64)) ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
