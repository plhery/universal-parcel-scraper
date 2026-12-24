/**
 * Hợp Nhất's tracking page, `/track-and-trace/{number}` on hopnhat.com, rendered on the server in Vietnamese. A
 * shipment it knows comes back with a box of its details (`ship-information`): the number asked (`Mã vận đơn`),
 * HNC's own waybill when the number is a partner's (`Mã bill HNC`), the masked sender and recipient, the dates it
 * was taken and delivered, and its state; then its updates, newest first, grouped by day ("04 tháng 11, 2019"),
 * each with its time and offset ("15:49 (UTC+07:00)") and its wording. The page lists the updates twice, as a
 * timeline for wide screens and a table for narrow ones; the timeline is read. A number the tracker does not know
 * comes back with a notice that the waybill was not found.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { hopNhatStage, statusMap } from './status.js';

export const PROVIDER = 'Hợp Nhất Express';
// A found page is about 60 kB.
export const HOP_NHAT_MAX_BYTES = 512 * 1024;

// HNC's waybills are fifteen digits; the tracker also takes the partner number a shipment came in under, such as a
// UPS 1Z number. Letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const DAY = /^(\d{1,2}) tháng (\d{1,2}), (\d{4})$/u;
const TIME = /^([01]\d|2[0-3]):([0-5]\d) \(UTC([+-](?:0\d|1[0-4]):[0-5]\d)\)$/;
const NOT_FOUND = /không tìm thấy mã vận đơn/iu;
// Bot checks a CDN or firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|requested URL was rejected|g-recaptcha|h-captcha/i;
// The office an update names: the one it was received into or by, or moved out of.
const OFFICE = [/^Nhận vào (.+)$/u, /^(.+?) đã nhận được$/u, /^Đã chuyển ra khỏi (.+?) tới .+$/u];
// The town an office names in brackets, as "Tổ vận hành Ecom (HO CHI MINH)".
const TOWN = /\(([^()]{2,80})\)$/u;
// Who a delivery was handed to: "Đã chuyển tới ông(bà) OANH vào lúc 15:49:00".
const TAKEN = /^Đã chuyển tới ông\(bà\) (.{1,120}?) vào lúc /u;
const MAX_ROWS = 500;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A number the tracker takes, upper case and without spaces. */
export function normalizeHopNhatNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** The address of the tracking page for one number. */
export const hopNhatTrackingUrl = (number: string) => `https://hopnhat.com/track-and-trace/${encodeURIComponent(number)}`;

/** The values of the details box, by their label without the colon. */
function details($: CheerioAPI): Map<string, string> {
  const values = new Map<string, string>();
  $('.ship-information .information .row').each((_, node) => {
    const cells = $(node).children('div');
    if (cells.length !== 2) return;
    const label = clean(cells.first().text(), 80).replace(/:$/u, '');
    if (label && !values.has(label)) values.set(label, clean(cells.last().text(), 120));
  });
  return values;
}

/** An update's instant at the offset the page states. */
function instant(day: string, time: string): string {
  const date = DAY.exec(day);
  const clock = TIME.exec(time);
  const iso = date && clock
    ? explicitOffsetTime(`${date[3]}-${date[2]!.padStart(2, '0')}-${date[1]!.padStart(2, '0')}T${clock[1]}:${clock[2]}:00${clock[3]}`)
    : null;
  if (!iso) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid update time`);
  return iso.iso;
}

/** The town of the office an update names, else the office as written. */
function locationOf(description: string): string | undefined {
  for (const pattern of OFFICE) {
    const office = pattern.exec(description)?.[1]?.trim();
    if (office) return TOWN.exec(office)?.[1]?.trim() || office;
  }
  return undefined;
}

/** The page for one number: its updates, newest first, once each, who took the parcel and HNC's own waybill of a partner number. */
export function parseHopNhat(html: string, raw: string): CarrierResult {
  const number = normalizeHopNhatNumber(raw);
  const $ = load(html);
  const box = $('.ship-information');
  if (!box.length) {
    if (NOT_FOUND.test(clean($('body').text(), 100_000))) throw new NotFoundError(PROVIDER);
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an answer`);
  }
  if (box.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unexpected number of shipments`);
  const shown = details($);
  const echoed = shown.get('Mã vận đơn');
  if (!echoed) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its number`);
  if (squeeze(echoed) !== number) throw new SchemaError(PROVIDER, `${PROVIDER} answered for a different number`);

  const timelines = $('.timeline-container.d-md-block');
  if (timelines.length > 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned more than one timeline`);
  const groups = timelines.children('.timeline-group');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  groups.each((_, group) => {
    const day = clean($(group).find('.timeline-date .full-date').first().text(), 40);
    $(group).children('.timeline-item').each((__, item) => {
      if (events.length >= MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
      const description = clean($(item).children('.timeline-status').text(), 300);
      if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned an update without its wording`);
      const time = instant(day, clean($(item).find('.timeline-time span').first().text(), 40));
      const key = JSON.stringify([time, description]);
      if (seen.has(key)) return;
      seen.add(key);
      const location = locationOf(description);
      const staged = hopNhatStage(description);
      events.push({ time, ...(location ? { location } : {}), description,
        ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
    });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first, as the page lists them; the page's order breaks ties.
  const ordered = events.map((event, index) => ({ event, at: Date.parse(event.time!), index }))
    .sort((a, b) => b.at - a.at || a.index - b.index).map(({ event }) => event);
  const newest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // A name with a staff number is HNC's own courier.
  const taker = stage === 'delivered' ? TAKEN.exec(ordered.find((event) => event.stage === 'delivered')?.description ?? '')?.[1]?.trim() : undefined;
  const waybill = shown.get('Mã bill HNC');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(taker && !/\d/.test(taker) ? { signed_by: taker } : {}),
    ...(waybill && /^[A-Z0-9]{6,30}$/i.test(waybill) ? { shipment_number: waybill.toUpperCase() } : {}),
    events: ordered,
  };
}
