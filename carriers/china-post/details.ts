import { locatePlace } from '../../places/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { stepInPlace } from '../../core/result/stepPlace.js';
import { chinaPostCountry, chinaPostPlace } from './status.js';

// What a delivery's text gives between 【】 or after the label: "您的快件已代收【示例站签收】", "已签收【本人】",
// "已妥投，签收人：示例".
const SIGNER = /(?:已(?:代)?签收|已代收)【([^【】]{1,60})】|签收人\s*[:：]\s*([^，,。；;、【】]{1,40})/u;

/** Who took the parcel, as a delivery's text names them ("本人" is the recipient), or undefined. */
export function chinaPostSigner(text: string): string | undefined {
  const match = SIGNER.exec(text);
  const signer = (match?.[1] ?? match?.[2] ?? '').replace(/^签收人\s*[:：]\s*/u, '').replace(/(?<=.)签收$/u, '').trim();
  return signer || undefined;
}

/**
 * The locker, shop or station a parcel waits at: "您的快件已派送至【示例超市(东门)】，自提点电话:…，请您凭取件码领取快件", or
 * "您的快件已投至【示例驿站】" or "您的邮件已代收【示例邮站签收】", read on a scan staged ready for pickup alone.
 */
export function chinaPostPickupPoint(text: string): string | undefined {
  return /已(?:投至|代收|(?:派送|投递|送达?)至(?=.*(?:自提|取件|领取)))【([^【】]{1,100})】/u.exec(text)?.[1]?.trim().replace(/(?<=.)签收$/u, '') || undefined;
}

/** Where a delivery's text says the parcel was left: "您的快件已投至【家门口】" (at the front door). */
export function chinaPostLeftAt(text: string): string | undefined {
  return /已投至【([^【】]{1,60})】/u.exec(text)?.[1]?.trim() || undefined;
}

/**
 * Who took a parcel that stands delivered or where it was left, and where one waits or was collected, from its scans'
 * texts, newest first. A later movement or a return ends them.
 */
export function chinaPostHandover(stage: string | undefined, scans: readonly (CarrierEvent & { text: string })[]): Pick<CarrierResult, 'signed_by' | 'delivery_note' | 'pickup_point'> {
  if (stage !== 'delivered' && stage !== 'ready_for_pickup') return {};
  const standing = sinceLastMove(scans);
  const read = (of: string, reader: (text: string) => string | undefined) => standing.filter((scan) => scan.stage === of).map((scan) => reader(scan.text)).find(Boolean);
  const signer = stage === 'delivered' ? read('delivered', chinaPostSigner) : undefined;
  const left = stage === 'delivered' ? read('delivered', chinaPostLeftAt) : undefined;
  const pickup = read('ready_for_pickup', chinaPostPickupPoint);
  return { ...(signer ? { signed_by: signer } : {}), ...(left ? { delivery_note: left } : {}), ...(pickup ? { pickup_point: pickup } : {}) };
}

// A region written right before its town, without a space: "Example RegionExample Town".
const REGION_AND_TOWN = /^(\p{Lu}[\p{Script=Latin} .'’-]{2,}?\p{Ll})(\p{Lu}.*)$/u;
const TOWN = /^\p{Lu}(?=.*\p{Ll})[\p{Script=Latin} .,'’()-]{1,99}$/u;

/**
 * The recipient's town abroad, which the app's scans hold: a town alone or behind its region or country. Chinese and
 * all-capital values are not read: the first may be a town on the way, and the second does not show where a region ends.
 */
export function chinaPostReceiverTown(value: string, destination: string | undefined): string | undefined {
  if (!TOWN.test(value)) return undefined;
  const [, region, town] = REGION_AND_TOWN.exec(value) ?? [];
  if (!region || !town) return value;
  return destination && region === REGION_NAMES.of(destination) ? town : `${town}, ${region}`;
}

// The guest preview gives a line's own words where a scan's place belongs, at times with the place in 【】 or before
// "DELIVERED": "Out For Delivery", "Departure from Airport", "Delivered【Example Town】", "SW1A 1AA DELIVERED".
const EVENT_WORDS = String.raw`(?:arriv(?:al|ed)|depart(?:ure|ed)|dispatch(?:ing|ed)|delivered|out for delivery|in transit|received|(?:export |import )?customs clearance|shipment|picked up|handed over|flight|held|processed)`;
const EVENT_PLACE = new RegExp(String.raw`^${EVENT_WORDS}\b[^【】]*(?:【([^【】]*)】?)?$`, 'iu');
// What a line files a scan under instead of a place: the flight's or customs' own.
const NO_PLACE = /^(?:air|customs)$/i;
const BEFORE_DELIVERED = /^(.+?)\s+DELIVERED$/;
const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
const GB_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i;
/** The 【】 after the label: the destination's code, its region and the place again, at times cut, or a place alone. */
const CLOSING = /【(?:([A-Z]{2})(?=[\s】]))?\s*(.*?)】?$/u;

/**
 * The place of one guest preview scan, from its place and its text ("Example Town DO，已妥投【GB Example County 】"):
 * the town or office, or the postcode of a delivery that gives it alone, then the country. The text's region is the
 * recipient's: a round's or delivery's depot no gazetteer knows ("IZT-Example.DS") or a postcode takes it too. A country a
 * step names in the place's stead ("澳大利亚 Customs Clearance Completed") is it unless the recipient's, `destination`, is another.
 */
export function chinaPostPreviewPlace(city: string, text: string, delivering: boolean, destination?: string): string | undefined {
  const closing = CLOSING.exec(text.startsWith(city) ? text.slice(city.length) : text);
  const country = closing?.[1];
  const words = EVENT_PLACE.exec(city);
  const step = stepInPlace(city);
  let place = step ? '' : (words ? words[1] ?? '' : BEFORE_DELIVERED.exec(city)?.[1] ?? city).trim();
  // "启运【香港】": the place is after the label alone, in the first brackets of a line that goes on ("离开【…】，正在发往【…】"), never in the courier's.
  if (!place && !country) place = closing?.[2]?.split('】')[0]!.trim() ?? '';
  if (/[电電][话話]/.test(place)) place = '';
  // A country's code is its place whole, not one more place in it: "FR，…【FR FR】".
  if (EVENT_PLACE.test(place) || NO_PLACE.test(place) || stepInPlace(place) || (country && place.toUpperCase() === country)) place = '';
  if (country === 'GB') place = place.replace(GB_POSTCODE, (postcode) => postcode.toUpperCase());
  const named = country ?? (destination && step?.country !== destination ? undefined : step?.country);
  if (!place) return named && REGION_NAMES.of(named);
  if (!country) return chinaPostPlace(place);
  // "EXAMPLE TOWN, TX 99999" is whole.
  if (/, [A-Z]{2} \d{5}(?:-\d{4})?$/.test(place)) return place;
  const known = [`${place}, ${country}`, place].find((written) => {
    const found = locatePlace(written, { countries: [country], carriers: ['china-post'] });
    return found?.precision === 'city' && found.country === country;
  });
  const region = !known && delivering ? regionOf(closing?.[2] ?? '', city) : '';
  return known ?? [place, region, country].filter(Boolean).join(', ');
}

/** The region the closing 【】 gives before it repeats the scan's place, when it is one: "ENG" is a code. */
function regionOf(closing: string, city: string): string {
  const repeated = city.replaceAll(',', '，');
  const at = closing.indexOf(repeated);
  const region = (at < 0 ? closing.replace(/【.*$/u, '') : closing.slice(0, at)).trim();
  return /^[\p{L}][\p{L} .'’-]{3,}$/u.test(region) && !EVENT_PLACE.test(region) ? region : '';
}

/** The country of the preview's recipient, "英国 Example County" or "美国". */
export function chinaPostPreviewDestination(receiver: string): string | undefined {
  return chinaPostCountry(receiver.split(/[\s，,]/u, 1)[0]!);
}

/** An item sent abroad has a round in China only on its way back, and that courier is its sender's. */
export const sentAbroad = (number: string) => /^[A-Z]{2}\d{9}CN$/.test(number);
