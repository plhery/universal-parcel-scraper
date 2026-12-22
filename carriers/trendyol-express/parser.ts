import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { trendyolStage } from './status.js';

export const PROVIDER = 'Trendyol Express';
export const TRENDYOL_MAX_BYTES = 1_000_000;
const CHALLENGE = /_cf_chl_opt|cf-error-details|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

export function normalizeTrendyolNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^\d{16}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Trendyol Express shipment numbers have sixteen digits');
  return number;
}

export function trendyolTrackingUrl(number: string): string {
  return `https://kargotakip.trendyol.com/?${new URLSearchParams({ orderNumber: normalizeTrendyolNumber(number) })}`;
}

function clock(raw: string): string {
  const text = paddedDate(raw);
  if (!/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(text)) throw new SchemaError(PROVIDER, 'Trendyol Express returned an invalid scan clock');
  const date = DateTime.fromFormat(text, 'dd.MM.yyyy HH:mm', { zone: 'UTC' });
  // UTC validates the calendar digits only; the carrier supplies no offset.
  if (!date.isValid || date.toFormat('dd.MM.yyyy HH:mm') !== text) throw new SchemaError(PROVIDER, 'Trendyol Express returned an invalid scan day');
  return date.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

const MONTHS = ['ocak', 'şubat', 'mart', 'nisan', 'mayıs', 'haziran', 'temmuz', 'ağustos', 'eylül', 'ekim', 'kasım', 'aralık'];

/**
 * The day the progress card estimates, "22 Aralık Salı": a day, a month's name and a weekday. The
 * page prints no year, so it is the one that puts the day nearest the newest scan.
 */
function estimatedDay(text: string, newest: string): string | null {
  const [, day, name] = /^(\d{1,2})\s+(\p{L}+)(?:\s+\p{L}+)?$/u.exec(text) ?? [];
  const month = MONTHS.indexOf(name?.toLocaleLowerCase('tr-TR') ?? '') + 1;
  if (!month) return null;
  const year = Number(newest.slice(0, 4));
  const away = (written: string) => Math.abs(Date.parse(written) - Date.parse(newest.slice(0, 10)));
  return [year - 1, year, year + 1].flatMap((candidate) => calendarDay(candidate, month, Number(day)) ?? [])
    .sort((left, right) => away(left) - away(right))[0] ?? null;
}

/** A name field of the page: the recipient, or who took the parcel; anything without a letter is no name. */
function nameOf(text: string): string {
  const name = clean(text.replace(/^\s*teslim\s+alan(?:\s+kişi)?\s*:?\s*/i, ''), 120);
  return /\p{L}/u.test(name) ? name : '';
}

/** The entire timeline is in the DOM even when its expand control hides it. */
export function parseTrendyol(html: string, raw: string): CarrierResult {
  const number = normalizeTrendyolNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Trendyol Express answered with a browser check');
  const $ = load(html);
  if ($('#root > .preloader').length) throw new IndeterminateError(PROVIDER, 'Trendyol Express has not finished loading its result');
  const missing = $('section.not-found-wrapper');
  if (missing.length) {
    const quoted = missing.find('p b');
    if (missing.length !== 1 || quoted.length !== 1 || quoted.text().trim() !== number) {
      throw new IndeterminateError(PROVIDER, 'Trendyol Express did not identify the missing shipment');
    }
    if (!/Sonuç Bulunamadı/.test(missing.find('h1').text()) || $('[id=history-list-item]').length) {
      throw new SchemaError(PROVIDER, 'Trendyol Express returned conflicting tracking results');
    }
    throw new NotFoundError(PROVIDER);
  }
  // Despite the URL parameter's name, the shipment is the page's delivery number.
  // Its order number is the marketplace reference and cannot confirm this lookup.
  const own = $('[id=delivery-number-list-item-value]');
  if (own.length !== 1) throw new SchemaError(PROVIDER, 'Trendyol Express returned no unique shipment number');
  if (own.text().trim() !== number) throw new IndeterminateError(PROVIDER, 'Trendyol Express answered for another shipment');
  const rows = $('[id=history-list-item]');
  if (rows.length > 500) throw new SchemaError(PROVIDER, 'Trendyol Express returned too many scans');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  let signer = '';
  for (const row of rows.toArray()) {
    const status = $(row).children('[id=history-list-item-status]');
    const stamp = status.children('time');
    if (status.length !== 1 || stamp.length !== 1) throw new SchemaError(PROVIDER, 'Trendyol Express changed its scan layout');
    const local = clock(clean(stamp.text(), 40));
    const label = status.clone();
    label.children('time').remove();
    const wording = clean(label.text(), 200);
    if (!wording) throw new SchemaError(PROVIDER, 'Trendyol Express returned an unnamed scan');
    const staged = trendyolStage(wording);
    // The scan's own lines under its label: its detail, and the delivery's acknowledgement.
    const detail = clean($(row).children('[id=history-list-item-description]').text(), 200);
    const acknowledged = clean($(row).children('[id=history-list-item-delivered-info]').text(), 200);
    const note = [detail, acknowledged].filter(Boolean).join(', ');
    const description = note ? `${wording} (${note})` : wording;
    const location = clean($(row).children('[id=history-list-item-city]').text(), 160);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!signer && staged?.stage === 'delivered') signer = nameOf(acknowledged);
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // The page lists newest first; the progress rail also contains future steps.
  const staged = events.find(event => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const receiver = nameOf($('[id=receiver-name-list-item-value]').first().text());
  const address = clean($('[id=receiver-address-list-item-value]').first().text(), 300);
  // The label and its day stand side by side in the progress card.
  const label = $('span').filter((_, span) => clean($(span).text(), 60) === 'Tahmini Teslim Tarihi:').first();
  // Not once a return began. The card can keep a day that has passed, or a missed round's.
  const over = stage === 'delivered' || events.some((event) => event.stage === 'returned' || /(?:^|\s)[iİ]ade(?:\s|$)/i.test(event.description!));
  const day = over ? null : estimatedDay(clean(label.next('span').text(), 60), events[0]!.local_time!);
  const estimate = day && isDayAhead(day, events, (event) => event.local_time) ? day : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    last_status_text: clean($('#delivery-state').text(), 200) || events[0]!.description!,
    last_update: null, last_update_local: events[0]!.local_time!, expected_delivery: estimate,
    timezone: 'Europe/Istanbul', events,
  };
}
