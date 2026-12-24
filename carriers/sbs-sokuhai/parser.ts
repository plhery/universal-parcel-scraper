/**
 * SBS Sokuhai's detail page, `www.saqura-web.com/SBS_LTRC/KF_5020.aspx?IraNo={number}`, an ASP.NET
 * form that writes every value into a read-only input. It repeats the number in `txtIraNo` and the
 * parcel's status in `txtNewtype`, then fills up to four fixed steps, each a label, a clock
 * `MM月DD日 HH時MM分` without a year and an office: collection (`txtSyuka`, `txtShuYmd`,
 * `txtShuShop`), arrival at the delivering depot (`txtArrival`, `txtArrYmd`, `txtArrShop`), out for
 * delivery (`txtMotidasi`, `txtChiYmd`, `txtChiShop`) and delivery (`txtHaitatu`, `txtHaiymd`,
 * `txtHaiShop`). A number it holds no history for gets the same page with the steps empty and
 * 該当する番号が見つかりません。 as the status.
 *
 * The page also names the collecting and delivering offices with their addresses and phones,
 * which are not read.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { sbsStage } from './status.js';

export const PROVIDER = 'SBS Sokuhai';
export const CARRIER = 'sbs-sokuhai';
export const TIMEZONE = 'Asia/Tokyo';
// The page is about 20 kB, most of it ASP.NET form state.
export const SBS_MAX_BYTES = 256 * 1024;

// The search form takes up to twenty characters; the tracker's numbers are digits, thirteen in every sample.
const NUMBER = /^\d{10,20}$/;
const CLOCK = /^(\d{2})月(\d{2})日 ([01]\d|2[0-3])時([0-5]\d)分$/;
const NOT_FOUND = '該当する番号が見つかりません。';
// Bot checks and firewall refusals that could stand in for the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|The requested URL was rejected|Request Rejected|g-recaptcha|h-captcha/i;
// The page's steps in order, each with its label, clock and office inputs.
const STEPS = [
  { label: 'txtSyuka', clock: 'txtShuYmd', office: 'txtShuShop' },
  { label: 'txtArrival', clock: 'txtArrYmd', office: 'txtArrShop' },
  { label: 'txtMotidasi', clock: 'txtChiYmd', office: 'txtChiShop' },
  { label: 'txtHaitatu', clock: 'txtHaiymd', office: 'txtHaiShop' },
] as const;
// Where a parcel was left without a signature, in the delivery step's label: "配達(置配(玄関ドア前))".
const LEFT = /^配達\(置配\((.+)\)\)$/;
// The tracker keeps a history for two months; a clock more than a day after the read is last year's.
const DAY_MS = 24 * 60 * 60 * 1000;

/** An SBS Sokuhai number: ten to twenty digits. */
export function normalizeSbsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/[\s.-]+/g, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'SBS Sokuhai numbers are ten to twenty digits');
  return number;
}

/** The one read-only input of this name, or null when the page has none. */
function field($: CheerioAPI, name: string): string | null {
  const inputs = $(`input[name="${name}"]`);
  if (inputs.length > 1) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned a page with repeated fields');
  return inputs.length ? clean(inputs.attr('value') ?? '', 200) : null;
}

/** A step's clock on Tokyo's clock, in the latest year that does not put it after the read. */
function readClock(value: string, readAt: number): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [, month, day, hour, minute] = match;
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric' }).format(readAt));
  for (const candidate of [year, year - 1]) {
    const date = calendarDay(candidate, Number(month), Number(day));
    const time = date ? zonedTime(`${date} ${hour}:${minute}`, 'yyyy-MM-dd HH:mm', TIMEZONE) : null;
    if (time && time.timestamp <= readAt + DAY_MS) return time.iso;
  }
  return null;
}

function readSteps($: CheerioAPI, readAt: number): CarrierEvent[] {
  return STEPS.flatMap((step, index) => {
    const label = field($, step.label);
    const clock = field($, step.clock);
    // Offices are written in full-width letters and digits, as ＴＭ摂津１.
    const office = field($, step.office)?.normalize('NFKC') ?? null;
    if (label === null || clock === null || office === null) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned a page without its steps');
    if (!clock) return [];
    const time = readClock(clock, readAt);
    if (!time || !label) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned an invalid step');
    const stage = sbsStage(label);
    return [{ index, event: {
      time, description: label,
      ...(office ? { location: office } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
    } satisfies CarrierEvent }];
  })
    // Newest first; steps of one minute keep the later step first.
    .sort((left, right) => Date.parse(right.event.time) - Date.parse(left.event.time) || right.index - left.index)
    .map(({ event }) => event);
}

/** The detail page of one number, read at `readAt`, which dates the page's clocks without a year. */
export function parseSbs(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeSbsNumber(raw);
  const $ = load(html);
  const shown = field($, 'txtIraNo');
  const status = field($, 'txtNewtype');
  if (shown === null || status === null || $('form#Form1').length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'SBS Sokuhai answered with a browser check');
    throw new SchemaError(PROVIDER, 'SBS Sokuhai returned an unexpected page');
  }
  if (!shown) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned a page without the number asked');
  if (shown.normalize('NFKC') !== number) throw new IndeterminateError(PROVIDER, 'SBS Sokuhai answered for another number');

  const events = readSteps($, readAt);
  if (status === NOT_FOUND) {
    if (events.length) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned steps for a number it does not find');
    // The tracker keeps two months of history, so an expired parcel reads so too.
    throw new NotFoundError(PROVIDER, 'SBS Sokuhai holds no history for this number');
  }
  if (!status) throw new SchemaError(PROVIDER, 'SBS Sokuhai returned a page without a status');
  // The page's status is the parcel's; a step's label tells less, as 持出 beside 配達中です.
  const current = sbsStage(status) ?? events.map((event) => sbsStage(event.description ?? '')).find(Boolean) ?? null;
  const newest = events[0];
  const left = current?.stage === 'delivered' ? LEFT.exec(field($, 'txtHaitatu') ?? '')?.[1] : undefined;
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: status,
    last_update: newest?.time ?? null,
    expected_delivery: null,
    timezone: TIMEZONE,
    ...(left ? { delivery_note: left } : {}),
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
