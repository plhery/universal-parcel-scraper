import type { CarrierEvent } from '../../core/result/index.js';
import { isoTime } from '../../core/time/index.js';

const ORDER_NOTICE = /^Order information received\. We['’]re expecting your parcel to arrive with us\.?$/i;

/** The zone of Poste Italiane's scans. */
export const POSTE_ITALIANE_ZONE = 'Europe/Rome';

/**
 * Whether a row of a line into Italy is its copy of Poste Italiane's notice of the sender's data, which Poste writes
 * while the parcel is still in China. Other posts' lines use the same sentence, so the line must lead to Poste.
 */
export const isPosteOrderNotice = (wording: string): boolean => ORDER_NOTICE.test(wording.trim());

/**
 * The time of such a copy, which a line gives as a wall clock without a zone: the digits are Poste's, Italy's. Read as
 * the line's own, on Beijing's clock, the notice came seven hours before the line's receipt of the same data in winter
 * and six in summer. Null for a clock Italy skips.
 */
export function posteOrderNoticeTime(wall: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  const time = isoTime(wall, POSTE_ITALIANE_ZONE);
  return time && { time: time.iso, time_zone: POSTE_ITALIANE_ZONE, time_zone_basis: 'carrier' };
}
