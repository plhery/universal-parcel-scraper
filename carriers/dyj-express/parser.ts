import type { HualeiTenant } from '../gzyl/hualei.js';
import { kunExpressClock, splitKunExpressRow } from '../kun-express/parser.js';
import { dyjExpressStage } from './status.js';

export const PROVIDER = 'DYJ Express';
export const DYJ_EXPRESS_ORIGIN = 'http://43.138.180.250:8082';

// USPS's category of a scan, ahead of its status: "On the Way, Arrived at USPS Facility", or with no comma,
// "On the Way In Transit, Arriving On Time".
const CATEGORY = /^on the way,?\s+(?=\S)/i;
// USPS's step between two facilities with the forecast it has while it is the newest scan, and the same step copied later.
const FORECAST_STEP = /^in transit(?: to next facility)?, arriving (?:on time|late)$/i;
const STEP = /^in transit to next facility$/i;

/**
 * The tracker copies a USPS scan when it is the newest, with USPS's category before it and USPS's explanation after an
 * arrow ("On the Way, Arrived at USPS Facility -> Your item arrived at our USPS facility in …"), and again without them
 * at a later look. Both read as USPS's status alone, so the scan is told once.
 */
export function splitDyjExpressRow(content: string, location: string): { content: string; location: string } {
  const row = splitKunExpressRow(content, location);
  return { content: row.content.replace(CATEGORY, ''), location: row.location };
}

/** The step copied with its forecast and copied again without it, at one clock and place, is one scan: the plain row stays. */
const repeatsForecast = (wording: string, other: string): boolean => FORECAST_STEP.test(wording) && STEP.test(other);

/**
 * DYJ Express's (深圳达运佳国际物流) tenant of the Hualei platform. Its US line hands the parcel to
 * USPS, whose number the record gives as the channel's transfer number, without a channel name.
 * The tracker copies USPS's scans the way Kun Express's does: to the minute on the facility's
 * clock, while the line's own rows come to the second on the platform's Beijing clock.
 */
export const DYJ_EXPRESS: HualeiTenant = {
  carrier: 'dyj-express', provider: PROVIDER, origin: DYJ_EXPRESS_ORIGIN, stage: dyjExpressStage,
  split: splitDyjExpressRow, clock: kunExpressClock, repeats: repeatsForecast, unlabelledPartners: ['usps'],
};
