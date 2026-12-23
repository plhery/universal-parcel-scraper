import type { CarrierResult } from '../../core/result/index.js';
import { hualeiGofoClock } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { repeatsBulongguojiRow } from '../bulongguoji/parser.js';
import { splitKunExpressRow } from '../kun-express/parser.js';
import { benbenStage, isBenbenNotice } from './status.js';

export const PROVIDER = 'Benben';
export const BENBEN_ORIGIN = 'http://119.29.253.160:8082';

// A row of the US line naming the number the delivering carrier tracks.
const HAND_OFF = /^Last Mile Tracking Number:\s*([A-Z0-9]{6,40})$/i;

// The label, made as the warehouse takes the parcel in: SwiftX's clock reads fifteen hours before the receipt's, in winter too.
const LABEL = /^Shipping Label Created$/i;
// A GOFO number in the hand-off's row: GOFO's own reply gives the label the same digits on Pacific time.
const GOFO_NUMBER = /^GFUS\d+$/i;

// USPS's step between two facilities, which names neither: "In Transit to Next Facility", or under USPS's category and
// with its explanation, "On the Way In Transit, Arriving On Time -> …".
const BETWEEN_FACILITIES = /^(?:on the way,? )?in transit(?: to next facility)?(?:, arriving (?:on time|late))?$/i;
const USPS_FACILITY = /\bUSPS\b/;

const handOff = (content: string): string | undefined => HAND_OFF.exec(content.trim())?.[1];

/**
 * The forwarder's rows are on the platform's Beijing clock, abroad too, where they name the country alone ("US"): it has written
 * the landing within the hour of its clock. The delivering carriers' scans keep their site's wall clock: SwiftX's and GOFO's
 * name the site's town after a comma, and USPS's explanations repeat the digits as local time, at "KEARNY NJ
 * DISTRIBUTION CENTER" and on the way at "US" too. The label is on its carrier's clock.
 */
function benbenClock(row: HualeiRow, rows: readonly HualeiRow[]): ReturnType<NonNullable<HualeiTenant['clock']>> {
  const { content, location } = splitKunExpressRow(row.content, row.location);
  if (LABEL.test(content)) {
    const gofo = rows.some((other) => GOFO_NUMBER.test(handOff(other.content) ?? '')) ? hualeiGofoClock(row) : null;
    return gofo ?? { offset: '-07:00' };
  }
  return location.includes(',') || USPS_FACILITY.test(content) || BETWEEN_FACILITIES.test(content) ? 'wall' : 'platform';
}

/**
 * Benben's tenant of the Hualei platform. Its US line names the delivering carrier's number in a row of its own, without
 * naming the carrier: SwiftX's or GOFO's. Its line from a warehouse in the United States copies one USPS scan twice, as
 * BULONGGUOJI's does: alone, and under USPS's category with its explanation.
 */
export const BENBEN: HualeiTenant = { carrier: 'benben', provider: PROVIDER, origin: BENBEN_ORIGIN, stage: benbenStage,
  split: splitKunExpressRow, clock: benbenClock, handOff, unlabelledPartners: ['swiftx', 'gofo'],
  repeats: (wording, other) => repeatsBulongguojiRow(wording, other)
    || (BETWEEN_FACILITIES.test(wording) && /^in transit to next facility$/i.test(other) && wording.length > other.length),
  notice: (_code, wording) => isBenbenNotice(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBenbenTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BENBEN, readAt);
export const parseBenbenPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BENBEN, readAt);
