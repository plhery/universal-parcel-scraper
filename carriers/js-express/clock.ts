import { canadaProvinceTimeZone, countryCode, countryTimeZone, usStateTimeZone } from '../../core/time/index.js';
import { mainZone } from '../../places/zones.js';
import { emileStage } from '../emile/status.js';
import { isJsExpressSeaNote } from './status.js';

// Beijing time, the one clock of mainland China.
const CHINA_ZONE = 'Asia/Shanghai';
// Provinces, regions and municipalities of mainland China and its larger cities, in pinyin.
const CHINA_NAMES = [
  'Anhui', 'Beijing', 'Chongqing', 'Fujian', 'Gansu', 'Guangdong', 'Guangxi', 'Guizhou', 'Hainan', 'Hebei', 'Heilongjiang',
  'Henan', 'Hubei', 'Hunan', 'Inner Mongolia', 'Jiangsu', 'Jiangxi', 'Jilin', 'Liaoning', 'Ningxia', 'Qinghai', 'Shaanxi',
  'Shandong', 'Shanghai', 'Shanxi', 'Sichuan', 'Tianjin', 'Tibet', 'Xinjiang', 'Xizang', 'Yunnan', 'Zhejiang',
  'Changchun', 'Changsha', 'Changzhou', 'Chengdu', 'Dalian', 'Dongguan', 'Foshan', 'Fuzhou', 'Guangzhou', 'Guiyang',
  'Hangzhou', 'Harbin', 'Hefei', 'Huizhou', 'Jinan', 'Jinhua', 'Kunming', 'Kunshan', 'Lanzhou', 'Nanchang', 'Nanjing',
  'Nanning', 'Ningbo', 'Qingdao', 'Quanzhou', 'Shantou', 'Shenyang', 'Shenzhen', 'Shijiazhuang', 'Suzhou', 'Taiyuan',
  'Urumqi', 'Wenzhou', 'Wuhan', 'Wuxi', "Xi'?an", 'Xiamen', 'Yiwu', 'Zhengzhou', 'Zhongshan', 'Zhuhai',
];
// A label opening with a region of China, as "South China Transit Center", or with one of those names.
const CHINA_PLACE = new RegExp(`^(?:(?:north|south|east|west|central|north-?east|north-?west|south-?east|south-?west)\\s+china|${
  CHINA_NAMES.join('|')})(?![a-z'])`, 'i');
// A place written in Japanese: in kana, or with a kanji only Japan writes so, as a courier's branch, "…営業所", a
// station, "…駅", or a prefecture, "…県".
const JAPANESE_SCRIPT = /[\p{Script=Hiragana}\p{Script=Katakana}営駅県]/u;
// Japan's one clock.
const JAPAN_ZONE = 'Asia/Tokyo';
// A place written in Chinese, as a warehouse's "安徽总仓库-操作中心", not in Japanese nor in Korean script; Hong Kong,
// Macau and Taiwan written so are no mainland China.
const CHINESE_SCRIPT = /^(?=.*\p{Script=Han})(?!.*\p{Script=Hangul})(?!.*(?:香港|澳[门門]|台[湾灣]|臺灣))/u;
// A flight's departure, take-off or landing.
const FLIGHT = /\b(?:flights?|landing|landed|take-?off|uplifted)\b/i;

/**
 * Whether a row's place lies in mainland China: its first part is the
 * country, or it opens with a region, province or city of China, or it is
 * written in Chinese. A town of a US state or a Canadian province, as
 * "China, ME", does not.
 */
function inChina(place: string): boolean {
  const [first = '', ...rest] = place.split(',').map((part) => part.trim());
  if (rest.some((part) => usStateTimeZone(part) || canadaProvinceTimeZone(part))) return false;
  return countryCode(first) === 'CN' || CHINA_PLACE.test(first) || (CHINESE_SCRIPT.test(place) && !JAPANESE_SCRIPT.test(place));
}

/**
 * The clock of a row at a place written in Japanese, the Japanese courier's and customs broker's: Japan's one clock,
 * whatever offset the row states. Undefined for a row elsewhere.
 */
export function jsExpressJapanClock(location: string): string | undefined {
  return JAPANESE_SCRIPT.test(location) ? JAPAN_ZONE : undefined;
}

// Emile's own steps, as the trackers relaying Emile word them, in its capitals: the transit hub, the delivery task, the
// sorting and the outbound scan. No other courier words a step so.
const EMILE_STEPS = /^(?:ARRIVE TRANSITHUB|TASK ASSIGNED|ORDER SORTED|OUTBOUND SCANNED)$/;
// Emile's clock: its feed states Toronto's offset for each scan, -05:00 in winter and -04:00 in summer, wherever the depot is.
export const EMILE_ZONE = 'America/Toronto';

/** Whether a history relays Emile's scans: it holds one of Emile's own steps (`EMILE_STEPS`). */
export function relaysEmile(wordings: Iterable<string>): boolean {
  for (const wording of wordings) if (EMILE_STEPS.test(wording.trim())) return true;
  return false;
}

/**
 * Whether a row in a history that relays Emile is Emile's scan: one of Emile's wordings, in its capitals, other than
 * its records of the order (the waybill and the pre-alert), which its feed can state on UTC.
 */
export function isEmileScan(description: string): boolean {
  const wording = description.trim();
  const stage = /\p{Lu}/u.test(wording) && wording === wording.toUpperCase() ? emileStage(wording) : undefined;
  return stage !== undefined && stage !== 'registered';
}

/**
 * The clock of the delivering courier Emile's scan in a history that relays Emile (`relaysEmile`): Toronto's, whatever
 * depot it names, in Victoria or Calgary too, or none. Undefined for another row.
 */
export function jsExpressEmileClock(description: string, emile: boolean): string | undefined {
  return emile && isEmileScan(description) ? EMILE_ZONE : undefined;
}

/**
 * The clock of JS Express's notes on its sea and rail line to the US (`isJsExpressSeaNote`): Beijing time, whether a
 * note names the port of loading, the US port, the rail terminal inland or no place, and whatever offset it carries.
 * So read, a note that the container arrived, was unloaded or went on by rail on a local day comes on that day at the
 * port or terminal, and the order and the warehouse's receipt come minutes before the electronic notice and the
 * sorting centre's inbound scan. At the +01:00 17TRACK gives them, most of those notes come the day after the day they
 * name, and the rail leg's arrival came after 17TRACK relayed it. Undefined for another row.
 */
export function jsExpressSeaNoteClock(description: string): string | undefined {
  return isJsExpressSeaNote(description) ? CHINA_ZONE : undefined;
}

/**
 * The clock of a JS Express row at a place in mainland China: Beijing time,
 * for JS Express's and its line's warehouse, sorting and export rows alike,
 * and null for a flight's departure filed there, which keeps its wall clock.
 * Undefined for a row elsewhere or without a place.
 */
export function jsExpressChinaClock(description: string, location: string): string | null | undefined {
  if (!location || !inChina(location)) return undefined;
  return FLIGHT.test(description) ? null : CHINA_ZONE;
}

// La Poste's arrival in France and its passage through a platform, as the tracker words them.
const LA_POSTE_TRANSIT = /^(?:arrived at destination|handled by local carrier|transport to delivery cent(?:re|er))$/i;
// La Poste's sites as it names them: the hub at Roissy, a platform (PITP, PIC, PFC) and a delivery office (PPDC, PDC1).
const LA_POSTE_SITE = /(?:^PLATEFORME |\b(?:PITP|PIC|PFC|PPDC|PDC\d*)\b)/;

/**
 * The clock of La Poste's transit scans, stamped to the second at one of its sites: UTC, whatever offset the row states.
 * JS Express states Paris's, and each such scan then comes an hour before La Poste's own in winter; YunExpress and 4PX
 * relay the same digits. The platforms' transport rows, to the minute, and the delivery office's scans are on Paris's
 * clock. Undefined for another row.
 */
export function jsExpressLaPosteClock(local: string, description: string, location: string): string | undefined {
  return LA_POSTE_TRANSIT.test(description) && LA_POSTE_SITE.test(location) && !local.endsWith(':00') ? 'UTC' : undefined;
}

// Landmark Global's record of the parcel's data, which its hub at Liège Airport files.
const LANDMARK_RECORD = /^(?:shipment data uploaded|processed)$/i;
const LANDMARK_HUB = /^gr[aâ]ce-hollogne\b/i;

/**
 * The clock of Landmark Global's record of the parcel's data at its hub at Liège Airport: Belgium's. So read, the record
 * mostly comes a minute after the sorting centre in China scans the parcel in, which is when the line files it; on Beijing's
 * clock, as the scans around it, it came hours before the parcel was collected. Undefined for another row.
 */
export function jsExpressLandmarkRecordClock(description: string, location: string): string | undefined {
  return LANDMARK_RECORD.test(description.trim()) && LANDMARK_HUB.test(location.trim()) ? mainZone('BE') ?? undefined : undefined;
}

// The destination courier's record of the parcel's data, which the tracker files without a place.
const PARTNER_RECORD = /^data received$/i;

/**
 * The clock of the destination courier's "Data Received" without a place: the destination's, when that keeps one. The
 * tracker states its offset, always that clock's (Vienna's on a parcel to Austria, Athens's to Greece), while the
 * sorting centre's scans around it are on Beijing's. Undefined for another row, one with a place, or a destination of
 * several clocks or none.
 */
export function jsExpressPartnerRecordClock(description: string, location: string, destination: string | null): string | undefined {
  if (location.trim() || !PARTNER_RECORD.test(description.trim())) return undefined;
  return countryTimeZone(countryCode(destination)) ?? undefined;
}
