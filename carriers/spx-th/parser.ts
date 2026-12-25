import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeSpxNumber, parseSpxOrder, type SpxNetwork } from '../spx-id/regional.js';
import { statusMap } from './status.js';

// `th` is the tracker's own language.
export const SPX_TH: SpxNetwork = {
  id: 'spx-th', provider: 'SPX Express Thailand', origin: 'https://spx.co.th',
  language: 'th', spx: /^SPXTH\d{11}[0-9A-Z]$/, sls: /^TH\d{12}[0-9A-Z]?$/, statuses: statusMap,
};

// A station's name is SPX's code of it and its district: "HCTO-A - ปลวกแดง".
const STATION_CODE = /^[A-Z]{3,8}(?:-[A-Z])? - (?=\p{Script=Thai})/u;
// A sorting centre's is the code alone, and the scan's line writes its district after it: "…: SOCXอำเภอบางเสาธง [SPX Express]".
const DISTRICT = /^(?:อำเภอ|เขต)\p{Script=Thai}+/u;

/** The scan with the district as its place where the reply writes one, in place of SPX's own code. */
function atDistrict(event: CarrierEvent): CarrierEvent {
  const { location, description = '' } = event;
  if (!location) return event;
  if (STATION_CODE.test(location)) return { ...event, location: location.replace(STATION_CODE, '') };
  const at = description.indexOf(location);
  const district = at < 0 ? undefined : DISTRICT.exec(description.slice(at + location.length))?.[0];
  return district ? { ...event, location: district } : event;
}

export const normalizeSpxThNumber = (raw: string): string => normalizeSpxNumber(SPX_TH, raw);
export function parseSpxTh(payload: unknown, raw: string): CarrierResult {
  const result = parseSpxOrder(SPX_TH, payload, raw);
  return { ...result, events: result.events!.map(atDistrict) };
}
