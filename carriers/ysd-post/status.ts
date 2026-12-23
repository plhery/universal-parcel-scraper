import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { straightshipMappedStage, withoutStraightshipPlace } from '../straightship/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The delivery network's city before its own wording, with no space after the comma: "Toronto,Shipment picked up by
// Canada Post". The map lists such a row with the city as "…".
const CITY = /^[a-z][a-z .'-]{0,40},(?=\S)/;

// A US partner's facility named by its code, "Parcel received by ABC01.", and iMile's centre in Germany in 【】, "Delivery,
// Your order has arrived at 【…】". The map lists each name as "…".
const FACILITY_CODE = /^(parcel received by )[a-z]{2,6}\d{1,3}\.$/;
const CENTRE = /【[^【】]{1,60}】/g;
const placeless = (wording: string): string => wording.replace(FACILITY_CODE, '$1….').replace(CENTRE, '【…】');

/**
 * The stage YSD Post's map gives a row, by its `normalizeStatusWording` wording. The line writes
 * English for its own steps and the destination's, with kind codes that follow no one scheme, so a
 * row's code decides nothing. On the line to Canada it copies Straightship's rows, town and province
 * in brackets included: the line's map reads the few it stages otherwise, Straightship's the rest.
 */
export function ysdPostStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(CITY, '…,')) ?? WORDINGS.get(placeless(wording)) ?? WORDINGS.get(withoutStraightshipPlace(wording))
    ?? straightshipMappedStage(wording);
}

// YanWen's row naming the last-mile carrier's number for the parcel, after its own site and telephone, hours after the
// origin facility's arrival: "YWE/ WWW.YANWENEXPRESS.COM , TEL:… / LAST MILE TRACKING NUMBER:…".
// iMile words the same record after its own site's tracking page: "IMILE/ HTTPS://WWW.IMILE.COM/… , TEL:… / LAST MILE TRACKING NUMBER:…",
// and SpeedX after its site, for a parcel to the United States: "SPEEDX(US)/ HTTPS://SPEEDX.IO , TEL:… / LAST MILE TRACKING NUMBER:…".
const PARTNER_NUMBER = /^(?:ywe\/ www\.yanwenexpress\.com|imile\/ https:\/\/www\.imile\.com\/[a-z0-9/._-]{0,100}|speedx\(us\)\/ https:\/\/speedx\.io) , tel:[^/]{1,30}\/ last mile tracking number: ?([a-z0-9]{6,40})$/i;
// The line's own record names no carrier.
const LINE_NUMBER = /^last mile, tracking number ?[a-z0-9]{6,40}$/;
const LAST_MILE_NUMBER_NOTE = "YanWen's, iMile's, SpeedX's or the line's own record of the last-mile carrier's number for the parcel: data, not a movement, so the "
  + 'parcel keeps the stage of the scan before it.';

/** Whether a row, by its `normalizeStatusWording` wording, is a record that keeps the stage of the scan before it. */
export const isYsdPostNotice = (_code: string | null, wording: string): boolean =>
  PARTNER_NUMBER.test(wording) || LINE_NUMBER.test(wording);

/** A partner's record of the last-mile number in the words of the line's own, without the partner's site and telephone; any other row as it is. */
export function ysdPostWording(content: string): string {
  const number = PARTNER_NUMBER.exec(content.replace(/\s+/g, ' ').trim())?.[1];
  return number ? `Last mile, tracking number ${number}` : content;
}

export const statusMap: CarrierStatusMap = {
  stage: ysdPostStage,
  gaps: [],
  gapNote: (code, wording) => (isYsdPostNotice(code, wording) ? LAST_MILE_NUMBER_NOTE : undefined),
};
