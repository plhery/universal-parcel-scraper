/**
 * BicLogi Service's tracker at trace.delivery-tms.jp, KITOHA's ニナウ (Ninow) trace for the BIC tenant. A number's
 * page, `/status?voucher=<number>`, is rendered on the server: a summary table (問合番号, 配送予定日, 指定時間帯,
 * 最新配送状況, 配送会社) and the parcel's rows (状況, 日付, 時間, 担当営業所), oldest first. A number the tracker holds
 * nothing under gets the bare page, with the reason in the dialog script's `message`.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/index.js';
import { bicLogiStage } from './status.js';

export const PROVIDER = 'bic-logi-service';
// The page is a few kilobytes; its rows are a handful.
export const BIC_LOGI_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 100;

// The numbers the tracker answers are thirteen digits; the form checks nothing, so a little either side is asked.
const NUMBER = /^\d{10,16}$/;
// The page's title and KITOHA's footer: a page without both is not the tracker's.
const TITLE = /<title>\s*配送状況確認\s*<\/title>/;
const FOOTER = /KITOHA/;
// The dialog the page opens on load, empty on a parcel's page.
const MESSAGE = /var\s+message\s*=\s*"((?:[^"\\]|\\.)*)"/;
const NOT_FOUND = '該当する配送状況が見つからない';
const RESULT = /<div class="area_result">([\s\S]*?)<\/article>/;
const SUMMARY_ROW = /<th class="field">([\s\S]*?)<\/th>\s*<td>([\s\S]*?)<\/td>/g;
const TABLE_BODY = /<tbody>([\s\S]*?)<\/tbody>/g;
const ROW = /<tr>([\s\S]*?)<\/tr>/g;
const CELL = /<td>([\s\S]*?)<\/td>/g;
// "2026-11-10" and "13:45": a row's wall clock in Japan, without an offset.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
// "2026年11月10日": the planned delivery day.
const PLANNED = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;

/** A number for the tracker: digits, without spaces or hyphens. */
export function normalizeBicLogiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Enter the 問合番号 of the BicLogi Service delivery, in digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** The day a calendar date names, or nothing when it names none. */
function dayOf(pattern: RegExp, value: string): string | null {
  const parts = pattern.exec(value);
  return parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
}

/** The parcel on one number's page, its rows newest first on their wall clocks. */
export function parseBicLogiPage(page: string, raw: string): CarrierResult {
  const number = normalizeBicLogiNumber(raw);
  if (!TITLE.test(page) || !FOOTER.test(page)) return invalid('BicLogi Service answered with a page that is not its tracker');
  const message = MESSAGE.exec(page)?.[1] ?? invalid('BicLogi Service changed its tracking page');
  if (message.includes(NOT_FOUND)) throw new NotFoundError(PROVIDER, 'BicLogi Service has no delivery under this number yet');
  if (message) throw new IndeterminateError(PROVIDER, 'BicLogi Service refused the lookup');
  const result = RESULT.exec(page)?.[1] ?? invalid('BicLogi Service returned a page without a delivery');

  const summary = new Map([...result.matchAll(SUMMARY_ROW)].map((match) => [textFromHtml(match[1], 40), textFromHtml(match[2], 200)]));
  const named = summary.get('問合番号');
  if (named === undefined) return invalid('BicLogi Service returned a delivery without its number');
  if (named.replace(/[\s-]+/g, '') !== number) throw new IndeterminateError(PROVIDER, 'BicLogi Service answered for another number');
  const latest = summary.get('最新配送状況') ?? '';

  // The second table body holds the rows; the first is the summary.
  const body = [...result.matchAll(TABLE_BODY)][1]?.[1] ?? '';
  const rows = [...body.matchAll(ROW)];
  if (rows.length > MAX_ROWS) return invalid('BicLogi Service returned too many rows');
  const events: (CarrierEvent & { local_time: string })[] = rows.map((row, index) => {
    const cells = [...row[1]!.matchAll(CELL)].map((cell) => textFromHtml(cell[1], 200));
    if (cells.length !== 5) return invalid('BicLogi Service returned an invalid row');
    const [, description, date, time, depot] = cells as [string, string, string, string, string];
    const day = dayOf(DAY, date);
    const clock = TIME.exec(time);
    if (!description || !day || !clock) return invalid('BicLogi Service returned an invalid row');
    const stage = bicLogiStage(description);
    return { index, event: { local_time: `${day}T${clock[1]}:${clock[2]}:00`, description, ...(depot ? { location: depot } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) } };
  }).sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index).map(({ event }) => event);
  if (!latest && events.length === 0) return invalid('BicLogi Service returned a delivery without a status or rows');

  // The summary's state is the parcel's; a state the map does not know leaves the newest row's stage.
  const stage = bicLogiStage(latest) ?? events.find((event) => event.stage)?.stage as Stage | undefined;
  const planned = summary.get('配送予定日') ?? '';
  const expected = stage === 'delivered' ? null : dayOf(PLANNED, planned);
  if (planned && !PLANNED.test(planned)) return invalid('BicLogi Service returned an invalid delivery day');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest || events[0]!.description!,
    last_update: null,
    ...(events[0] ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: expected,
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
