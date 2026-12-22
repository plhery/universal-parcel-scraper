/**
 * Romfour's parcel tracker, `https://romfour.com/urmarire-colet?awb=<AWB>`, a server-rendered page.
 *
 * Every reply repeats the search form with the AWB. A found parcel adds a card with the AWB, its
 * current status as a label and the history, oldest first, each row a status and its wall clock
 * (`17.08.2026, ora 13:01`). An AWB the tracker does not hold gets a message naming it ("Nu am
 * găsit niciun colet cu numărul …"); a number that is not an AWB gets another one, marked as an
 * error.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { romfourStage, statusMap } from './status.js';

export const PROVIDER = 'Romfour';
export const ROMFOUR_TRACKER = 'https://romfour.com/urmarire-colet';
// A page is about 65 KB.
export const ROMFOUR_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 200;
// The page asks for the AWB on the receipt, digits and letters, up to 32 of them.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,32}$/;
const CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}),\s*ora\s+(\d{2}):(\d{2})$/u;
const NOT_FOUND = /^Nu am găsit niciun colet cu numărul\b/u;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|captcha/i;

/** A Romfour AWB: digits and letters, without spaces. */
export function normalizeRomfourNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Romfour AWB numbers are 4 to 32 digits and letters');
  return number;
}

/** The tracker's address for one AWB, as its search form sends it. */
export const romfourTrackingUrl = (raw: string): string =>
  `${ROMFOUR_TRACKER}?${new URLSearchParams({ awb: normalizeRomfourNumber(raw) })}`;

/** A row's wall clock, as the page writes it. */
export function romfourWallClock(text: string): string {
  const match = CLOCK.exec(clean(text, 40));
  if (!match) throw new SchemaError(PROVIDER, 'Romfour returned an invalid row time');
  const [day, month, year, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day
    || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, 'Romfour returned an invalid row time');
  }
  return at.toISOString().slice(0, 19);
}

const sameNumber = (value: string, number: string): boolean => normalizeTrackingNumber(clean(value, 64)) === number;

function rows($: CheerioAPI, card: ReturnType<CheerioAPI>): CarrierEvent[] {
  const items = card.find('ul.rf-istoric > li');
  if (items.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Romfour returned an invalid history');
  const events = items.toArray().map((item): CarrierEvent => {
    const description = clean($(item).children('b').text(), 200);
    if (!description) throw new SchemaError(PROVIDER, 'Romfour returned a row without a status');
    const staged = romfourStage(description);
    return { local_time: romfourWallClock($(item).children('small').text()), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  // The page lists the history oldest first; it is reversed before the sort, so rows of one clock keep its order.
  return events.reverse().sort((left, right) => right.local_time!.localeCompare(left.local_time!));
}

/** One reply of the tracker for an AWB: its parcel, or no parcel under it. */
export function parseRomfourPage(html: string, raw: string): CarrierResult {
  const number = normalizeRomfourNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Romfour answered with a browser check');
  // A page cut short could have lost its history.
  if (!/<\/body>/i.test(html)) throw new SchemaError(PROVIDER, 'Romfour returned an incomplete page');
  const $ = load(html);
  const tracker = $('section.rf-urm');
  const form = tracker.find(`form[action="${ROMFOUR_TRACKER}"] input[name="awb"]`);
  if (tracker.length !== 1 || form.length !== 1) throw new SchemaError(PROVIDER, 'Romfour answered with a page other than its tracker');
  if (!sameNumber(form.attr('value') ?? '', number)) throw new IndeterminateError(PROVIDER, 'Romfour answered without the AWB');

  const cards = tracker.find('.rf-card');
  if (!cards.length) {
    const messages = tracker.find('p.rf-mesaj');
    if (messages.length !== 1) throw new SchemaError(PROVIDER, 'Romfour answered without a parcel or a message');
    if (messages.hasClass('rf-mesaj--rau')) throw new InvalidInputError(PROVIDER, 'Romfour does not take this number as an AWB');
    if (NOT_FOUND.test(clean(messages.text(), 300)) && sameNumber(messages.find('strong').text(), number)) {
      throw new NotFoundError(PROVIDER, 'Romfour has no parcel under this AWB');
    }
    throw new IndeterminateError(PROVIDER, 'Romfour answered with a notice');
  }
  if (cards.length !== 1) throw new SchemaError(PROVIDER, 'Romfour returned an invalid parcel');
  if (!sameNumber(cards.find('.rf-awb span').text(), number)) throw new IndeterminateError(PROVIDER, 'Romfour answered for another parcel');
  const events = rows($, cards);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Romfour lists the parcel without a history', { reason: 'listed' });

  const latest = events[0]!;
  const label = clean(cards.find('.rf-eticheta').text(), 120);
  const lead = leadingScan(events, statusMap);
  // The label repeats the newest row's status; it stands for it when the rows give no stage.
  const labelled = !lead && label ? romfourStage(label) : null;
  const stage = (lead?.stage ?? labelled?.stage) as Stage | undefined;
  const source = lead?.stage_source ?? labelled?.source;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: label || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
