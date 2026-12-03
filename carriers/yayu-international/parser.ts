/**
 * 亚宇国际's tracking page on yy566.com, a site of the goods8.cn platform. The page posts
 * `{PageIndex, PageRows, OrderCodes: [number], TenantId, ShopId}` to `api.goods8.cn/OrderTrackLog/GetOrderTrackLogInfo`,
 * which answers `{Data, Success, Code, Msg, Total}`. The page draws `Data` newest first: each row's state
 * (`StateName`), time (`Datatime`) and wording (`Description`). A number the firm does not hold leaves `Data` empty.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Yayu International';
export const YAYU_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends the number as typed, trimmed; taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30T14:05:00", or with a space or slashes; seconds, a fraction and an offset optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A 亚宇国际 order number, upper case and without spaces. */
export function normalizeYayuNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, and its instant when the reply states an offset. */
function clock(value: unknown): { local: string; instant?: string } {
  const match = CLOCK.exec(text(value, 48));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  const local = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
  const offset = match[7];
  if (!offset) return { local };
  const zone = offset === 'Z' ? 'Z' : `${offset.slice(0, 3)}:${offset.slice(-2)}`;
  if (Number.isNaN(Date.parse(`${local}${zone}`))) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return { local, instant: `${local}${zone}` };
}

/** The tracking service's reply for one number: its rows newest first, on their wall clocks. */
export function parseYayuReply(body: string, raw: string): CarrierResult {
  const number = normalizeYayuNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('Code' in reply || 'Success' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page takes a reply as answered when it succeeds or carries code 200.
  if (reply.Success !== true && Number(reply.Code) !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const rows = reply.Data ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  if (!rows.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; state: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // The page shows no number; a row that names one must name the number asked.
    const named = squeeze(text(row.OrderCode, 64));
    if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    const state = text(row.StateName, 120);
    const wording = text(row.Description, 500);
    const description = wording || state;
    if (!description) continue;
    const { local, instant } = clock(row.Datatime);
    const key = JSON.stringify([local, state, wording]);
    if (seen.has(key)) continue;
    seen.add(key);
    const byState = state ? classifyWording(state, 'in_transit') : undefined;
    const worded = byState && byState.source !== 'none' ? byState : classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, state, event: { ...(instant ? { time: instant } : {}), local_time: local, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = kept[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    // The page heads the result with the latest row's state.
    last_status_text: latest.state || latest.event.description!,
    last_update: latest.event.time ?? null,
    last_update_local: latest.event.local_time!,
    expected_delivery: null,
    events,
  };
}
