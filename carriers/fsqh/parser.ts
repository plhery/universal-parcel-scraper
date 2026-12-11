import { isHualeiUsPartnerRow } from '../gzyl/gofo-rows.js';
import type { HualeiRow, HualeiTenant } from '../gzyl/hualei.js';
import { repeatsKunExpressRow, splitKunExpressRow } from '../kun-express/parser.js';
import { fsqhEnglish, fsqhStage, isFsqhNotice } from './status.js';

export const PROVIDER = 'FSQH';
export const FSQH_ORIGIN = 'http://www.fsqh.hailei2018.com:8082';

const CHINESE = /[一-鿿]/;
// A place written USPS's way, ending with the country or a ZIP code: "EXAMPLE TOWN, GA, US", "EXAMPLE TOWN, GA 30000",
// "EXAMPLE GA DISTRIBUTION CENTER, US". GOFO's rows name a town alone or with its state's code.
const USPS_PLACE = /,\s*(?:US|[A-Z]{2}\s+\d{5}(?:-\d{4})?)$/u;
const USPS = /\bUSPS\b/u;
const COUNTRY = /,\s*US$/u;

/** Whether a row is one the line from the US warehouse copies from USPS: placed USPS's way, or naming USPS. */
const isUspsCopy = (content: string, location: string): boolean => USPS_PLACE.test(location.trim()) || USPS.test(content);

/**
 * A row copied from USPS is cut as Kun Express cuts its copies: USPS's explanation after an arrow and the place's ZIP
 * code go, and so does the country after the place, so the copies of one scan read alike.
 */
export function splitFsqhRow(content: string, location: string): { content: string; location: string } {
  if (!isUspsCopy(content, location)) return { content, location };
  const parts = splitKunExpressRow(content, location);
  return { content: parts.content, location: parts.location.replace(COUNTRY, '') };
}

/**
 * A row's clock. The line's rows in China, placed in Chinese, at "CN" or without a place, or worded
 * in Chinese, are on the platform's Beijing clock, and so is a row the platform stamped as it wrote
 * it, its clock its writing's to the second, as the warehouse's receipt and departure are, whatever
 * place they name. So are the rows the line from the US warehouse copies from USPS: a scan USPS's
 * explanation dates at 12:40 pm Eastern daylight time comes at 00:40 the next day, and its label's
 * copies give the same minute to the second and to the minute. The rows the line copies from abroad,
 * an airport, warehouse or hub named in English, keep that place's wall clock, and so does GOFO's label.
 */
function fsqhClock({ clock, content, location, written }: HualeiRow): 'platform' | 'wall' {
  if (written && written.trim() === clock.trim()) return 'platform';
  if (isUspsCopy(content, location)) return 'platform';
  if (isHualeiUsPartnerRow(content, location)) return 'wall';
  const place = location.trim();
  return !place || place.toUpperCase() === 'CN' || CHINESE.test(place) || CHINESE.test(content) ? 'platform' : 'wall';
}

/**
 * FSQH's own tenant of the Hualei platform. A record holds the delivery carrier's number in its
 * transfer field without a channel: GOFO's on the line to the United States, USPS's on the line from
 * its US warehouse, Royal Mail's on the line to Britain, each claimed whole by its own rule. The
 * tracker can copy one USPS scan more than once in a minute, to the second and to the minute: it counts once.
 */
export const FSQH: HualeiTenant = {
  carrier: 'fsqh', provider: PROVIDER, origin: FSQH_ORIGIN, stage: fsqhStage, english: fsqhEnglish, split: splitFsqhRow,
  ownNumber: /^QH\d{12}FS$/, unlabelledPartners: ['gofo', 'usps', 'royal-mail'], clock: fsqhClock,
  repeats: (wording, other) => wording === other || repeatsKunExpressRow(wording, other),
  notice: (_code, wording) => isFsqhNotice(wording),
};
