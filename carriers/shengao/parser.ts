import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { hualeiBritishClock, hualeiColissimoClock, isHualeiDelivererScan } from '../gzyl/europe-rows.js';
import { dateHualeiGofoRows, isHualeiSwiftxRow, isHualeiUsPartnerRow, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { wordsOnce } from './identity.js';
import { isShengaoNotice, shengaoEnglish, shengaoStage } from './status.js';

export const PROVIDER = 'SHENGAO';
export const SHENGAO_ORIGIN = 'http://www.shengaoguojiwuliu.com:8082';

/**
 * A row's clock. SHENGAO's rows and the line's are on the platform's Beijing clock, and so are the rows the line
 * copies from a last-mile partner: the platform writes them hours after their clock, which on the destination's clock
 * would still be ahead of the writing. GOFO's rows in the United States, under a town and its state's code, keep GOFO's
 * wall clock, which `dateHualeiGofoRows` dates: read on Beijing's, a round that left its station in the afternoon would
 * deliver in the middle of the night. One the platform wrote less than twelve hours after its clock is on Beijing's.
 * SwiftX's scans there, under a town alone, keep their town's wall clock too.
 * Royal Mail's rows under "GB" and La Poste's are on their own clocks too, and the deliverer's without a place, after
 * the hand-over to it, on the destination's. Royal Mail's rows at an office alone ("Sample DO") are on Beijing's.
 */
export function shengaoClock(row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' | HualeiZoneClock {
  const { clock, content, location, written } = row;
  if (isHualeiUsPartnerRow(content, location)) return writtenBeforeUsScan(clock, written) ? 'platform' : 'wall';
  return hualeiBritishClock(row) ?? hualeiColissimoClock(row) ?? (isHualeiDelivererScan(row, rows) || isHualeiSwiftxRow(row, rows) ? 'wall' : 'platform');
}

/** SHENGAO's own tenant of the Hualei platform. */
export const SHENGAO: HualeiTenant = {
  carrier: 'shengao', provider: PROVIDER, origin: SHENGAO_ORIGIN, stage: shengaoStage, english: shengaoEnglish,
  clock: shengaoClock, notice: (_code, wording) => isShengaoNotice(wording), ownNumber: /^SA\d{10}GJ$/,
};

/**
 * The line drops a word of JFK's city: "Arrived at US NY York John F. Kennedy International Airport", at "York", as are the
 * parcel's rows after it, its clearance there.
 */
function placed(result: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  // Newest first.
  const landed = events.findIndex((event) => event.location === 'York' && /\bNY York\b/.test(event.description ?? ''));
  return landed < 0 ? result : { ...result, events: events.map((event, index) => (index <= landed && event.location === 'York' ? { ...event, location: 'New York, NY' } : event)) };
}

/** The rows a partner words with their place, shown without it (`wordsOnce`). */
function wordedOnce(result: CarrierResult): CarrierResult {
  const events = (result.events ?? []).map((event) => (event.description && event.location
    ? { ...event, description: wordsOnce(event.description, event.location) } : event));
  const place = events[0]?.location;
  return { ...result, events, ...(result.last_status_text && place ? { last_status_text: wordsOnce(result.last_status_text, place) } : {}) };
}

/** The minute of a row's clock. */
const minuteOf = (event: CarrierEvent): string => (event.time ?? event.local_time ?? '').slice(0, 16);

/**
 * The rows without the copies of a history the line wrote a second time, to the minute and with each place in the words
 * alone: "Handover to airline,CN,Handover to airline" beside "Handover to airline" at "CN", seconds later in the minute.
 */
function writtenOnce(result: CarrierResult): CarrierResult {
  const rows = result.events ?? [];
  const events = rows.filter((event) => event.location || !rows.some((other) => other.location && minuteOf(other) === minuteOf(event)
    && event.description !== other.description && wordsOnce(event.description ?? '', other.location) === other.description));
  return { ...result, events };
}

/** What SHENGAO's rows need once read: GOFO's dated on its stations' clocks, JFK's city, a partner's words shown once and each row once. */
export const shengaoRows = (result: CarrierResult): CarrierResult => writtenOnce(wordedOnce(placed(dateHualeiGofoRows(result))));

/** The track interface's reply, or null when it holds no row for the number. */
export function parseShengaoTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, SHENGAO, readAt);
  return result && shengaoRows(result);
}
export const parseShengaoPage = (html: string, number: string, readAt?: number): CarrierResult =>
  shengaoRows(parseHualeiPage(html, number, SHENGAO, readAt));
