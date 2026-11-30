import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { belStage, statusMap } from './status.js';

export const PROVIDER = 'BEL';
export const CARRIER = 'bel';
export const BEL_ORIGIN = 'https://8256.kingtrans.cn';
// Where the place goes, BEL's own rows say "warehouse" or carry a slash; neither is a place.
const NO_PLACE = /^(?:warehouse|[^\p{L}\p{N}]*)$/iu;

export const BEL: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: BEL_ORIGIN, stage: belStage, statusMap };

export const normalizeBelNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);

/** A record's rows without the words BEL writes where a place goes. */
export function withoutPlaceholders(result: CarrierResult): CarrierResult {
  if (!result.events) return result;
  return { ...result, events: result.events.map(({ location, ...event }): CarrierEvent =>
    (location && !NO_PLACE.test(location) ? { ...event, location } : event)) };
}

/** BEL's record for one waybill from its Kingtrans tracker. */
export const parseBel = (xml: string, number: string): CarrierResult => withoutPlaceholders(parseKingtransRecord(xml, number, BEL));
