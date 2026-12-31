import { locatePlace, placeTimeZone } from '../../places/index.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import { hualeiGofoClock, hualeiGofoStationClock, hualeiUsTown, isHualeiUsPartnerRow, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import type { HualeiRow, HualeiTenant, HualeiZoneClock } from '../gzyl/hualei.js';
import { jykjEnglish, jykjStage } from './status.js';

export const PROVIDER = 'JYKJ';
export const JYKJ_ORIGIN = 'http://121.5.23.112:8082';

// What follows the town and state of YWE's facility: "Example Town,IL,00000,US".
const AFTER_STATE = /(?:,\s*\d{5})?,\s*US$/;

/** A US facility's town and state, without the postcode and country after them; another place as written. */
function usPlace(location: string): string {
  const place = location.trim().replace(AFTER_STATE, '');
  return hualeiUsTown(place) ? place : location;
}

// YWE's order, which it places at its facility in the United States before the parcel has left China.
const ORDER = /^shipping order created\.?$/i;

/** A row's words without GOFO's support line, and its place as `usPlace` gives it, but for the order's: the parcel has not been there. */
export const splitJykjRow = (content: string, location: string): { content: string; location: string } =>
  ({ content: withoutGofoSupportLine(content), location: ORDER.test(content.trim()) ? '' : usPlace(location) });

/**
 * JYKJ's rows are on the platform's Beijing clock. The scans it copies from the US carriers that deliver,
 * GOFO and YWE, keep the clock of the town that makes them: YWE's order at a town in Illinois is as many
 * hours before JYKJ's own row of the same moment as Chicago's clock is behind Beijing's, and GOFO's rounds
 * would leave in the evening and deliver in the night on Beijing's. GOFO's stations and its label are dated on GOFO's clocks,
 * another scan on its town's. A scan of GOFO's under a station's name alone, or without a place, is read as on the
 * platform's other lines that end with GOFO.
 */
export function jykjClock(row: HualeiRow, rows: readonly HualeiRow[] = [row]): 'platform' | 'wall' | HualeiZoneClock {
  const { clock, content, written } = row;
  const location = usPlace(row.location);
  if (!isHualeiUsPartnerRow(content, location) || writtenBeforeUsScan(clock, written)) return hualeiGofoStationClock(row, rows) ?? 'platform';
  const gofo = hualeiGofoClock({ ...row, content: withoutGofoSupportLine(content), location });
  if (gofo) return gofo;
  const place = locatePlace(location, { countries: ['US'] });
  const zone = place && placeTimeZone(place);
  return zone ? { zone, basis: ORDER.test(content.trim()) ? 'carrier' : 'place' } : 'wall';
}

/**
 * JYKJ's (深圳美迎跨境供应链) tenant of the Hualei platform. Its lines into the United States end with GOFO
 * or YWE, whose scans the tracker copies under JYKJ's number without naming a carrier or another number.
 */
export const JYKJ: HualeiTenant = {
  carrier: 'jykj', provider: PROVIDER, origin: JYKJ_ORIGIN, stage: jykjStage, english: jykjEnglish, split: splitJykjRow, clock: jykjClock,
};
