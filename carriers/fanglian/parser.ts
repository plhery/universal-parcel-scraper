import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { fanglianStage, statusMap } from './status.js';

export const PROVIDER = 'Fanglian International Logistics';
export const CARRIER = 'fanglian';
export const FANGLIAN_ORIGIN = 'https://flqq.kingtrans.cn';

export const FANGLIAN: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: FANGLIAN_ORIGIN, stage: fanglianStage, statusMap };

export const normalizeFanglianNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Fanglian International Logistics' record for one waybill from its Kingtrans tracker. */
export const parseFanglian = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, FANGLIAN);
