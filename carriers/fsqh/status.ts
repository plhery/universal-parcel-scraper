import type { Stage } from '../../core/status/index.js';
import { englishHalf, englishHalves, statusWordings } from '../../core/status/english.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { yweRelayedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

// A row in Chinese then in English is shown in English, so its half is listed too.
const WORDINGS = statusWordings([...englishHalves(statuses.entries), ...statuses.entries]);

// Rows the line copies from abroad name the airport or warehouse, and the flight row its landing day, in half-width or
// full-width brackets, each listed apart.
const AIRPORT = /^(arrived at us )[a-z]{2} .{1,80}( airport)$/;
const WAREHOUSE = /^(your item arrived at us )[a-z]{2} .{1,80}( warehouse)$/;
// The staff type the landing day in any layout, or with a space: "（12 27）".
const LANDING_DAY = String.raw`${TYPED_DAY}|\d{1,2} \d{1,2}`;
const FLIGHT = new RegExp(String.raw`^(航班起飞，预计航班落地时间)(?:\((${LANDING_DAY})\)|（(${LANDING_DAY})）)$`);
// The line to Britain books the parcel on a flight by its day, "预计安排2026-12-11 航班", and another line as month and day,
// "预计配载2月28日航班". Their staff type the day, so any layout of it reads the same.
const PLANNED = new RegExp(String.raw`^(预计安排|预计配载)(${TYPED_DAY}) ?航班$`);
// The air agent's English flight rows name their day too: "Flight ETD Nov 24.", "The flight has departed Nov 24.", or with
// a question mark after the month, as Lingdong's copies of them show ("Flight ETD Dec? 10.").
const FLIGHT_DAY = /^(flight et[ad]|the flight has departed) [a-z]{3,9}[.?？]? ?\d{1,2}\.?$/;
// The same agent's customs row opens with the destination airport's code, as ZXSY's does.
const AIR_AGENT_CUSTOMS = /^[a-z]{3}(, customs clearance agent received the shipment in desti?nation country\.)$/;
// The line through FedEx books the flight by its day of the month: "完成报关,预订4号航班飞往迪拜".
const BOOKED = /^(完成报关[,，]预订)\d{1,2}(号航班飞往)/;
// The postal line's sort centre in China, named after the row in capitals: "Departed Facility in SHENZHEN".
const FACILITY = /^(arrived at sort facility|departed facility in) [a-z][a-z .-]{1,40}$/;
// USPS's status followed by its sentence, which names the facility, the day and the time: "Arrived at USPS Facility -> Your
// item arrived at our USPS facility in … on … at …". The status before the arrow is listed alone.
const USPS_SENTENCE = /^([^>]{1,80}?) -> your (?:item|package)\b.*$/;

// GOFO's delivery in France, then its note of the PIN and the door number used and its contact line: "Delivered by
// Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（…）". The note is listed as "…", and
// results show the row without either, "Delivered by Mailbox.".
const GOFO_DELIVERY = /^(delivered by [a-z][a-z ]{1,40})(?:, pin: .+|\.)$/;

// The bilingual rows of the line through Hong Kong name the days of its plan, "2026-11-29" or "12-2":
// "已到港，安排航司提货中，预计配载航班：12-2；Arrived HK，flight schedule:12-2".
const PLAN_DAY = new RegExp(String.raw`(?<![\d./-])${TYPED_DAY}(?![\d./-])`, 'g');

// A US partner's order opens with its town in brackets: "[…] Shipping Order Created.".
const TOWN = /^\[[^\]]{1,60}\](?= shipping order created\.$)/;
const listed = (key: string): boolean => WORDINGS.stage(key) !== undefined || WORDINGS.unstaged(key);

/** The wording a row is listed under: the place or the day a row names stands as "…". */
export const fsqhKey = (wording: string): string => {
  const key = wording.replace(AIRPORT, '$1…$2').replace(WAREHOUSE, '$1…$2')
    .replace(FLIGHT, (_row, flight: string, halfWidth?: string) => (halfWidth ? `${flight}(…)` : `${flight}（…）`)).replace(FLIGHT_DAY, '$1 …')
    .replace(AIR_AGENT_CUSTOMS, '…$1').replace(BOOKED, '完成报关,预订…$2').replace(PLANNED, (_row, booked: string) => `${booked}…${booked === '预计安排' ? ' ' : ''}航班`).replace(FACILITY, '$1 …').replace(TOWN, '[…]').replace(USPS_SENTENCE, '$1')
    .replace(GOFO_DELIVERY, '$1, pin: …');
  if (listed(key)) return key;
  const planned = key.replace(PLAN_DAY, '…');
  return planned !== key && listed(planned) ? planned : key;
};

/** The stage FSQH's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function fsqhStage(_code: string | null, wording: string): Stage | undefined {
  const key = fsqhKey(wording);
  if (listed(key)) return WORDINGS.stage(key);
  // YWE's scans, which the line copies in YWE's words after its own warehouse took the parcel.
  return yweRelayedStage(wording);
}

/** The English the adapter shows for a row in Chinese, the flight rows with their day, or in both languages, its own half as written (`shown`). */
export function fsqhEnglish(_code: string | null, wording: string, shown: string = wording): string | undefined {
  const flight = FLIGHT.exec(wording);
  const day = flight?.[2] ?? flight?.[3];
  if (day) return `Flight departed, expected to land on ${day.replace(' ', '-')}`;
  const planned = PLANNED.exec(wording)?.[2]?.replace(/[年月]/g, '-').replace('日', '');
  return planned ? `Booked on the flight of ${planned}` : WORDINGS.english(fsqhKey(wording)) ?? englishHalf(shown);
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is one the map lists without a stage: the booked flight's
 * departure or arrival day, a forecast, or the last mile's record of the parcel's data. Neither is a movement, so it
 * keeps the stage of the scan before it.
 */
export const isFsqhNotice = (wording: string): boolean => WORDINGS.unstaged(fsqhKey(wording));

const NOTICE_NOTE = 'A forecast of the booked flight, or a record of the parcel\'s data: the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: fsqhStage, gaps: [],
  gapNote: (_code, wording) => (isFsqhNotice(wording) ? NOTICE_NOTE : undefined) };
