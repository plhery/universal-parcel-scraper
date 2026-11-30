import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { makeFlyStage, statusMap } from './status.js';

export const PROVIDER = 'Make Fly';
export const CARRIER = 'make-fly';
export const MAKE_FLY_ORIGIN = 'https://mkf.kingtrans.cn';

export const MAKE_FLY: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: MAKE_FLY_ORIGIN, stage: makeFlyStage, statusMap };

export const normalizeMakeFlyNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Make Fly's record for one waybill from its Kingtrans tracker. */
export const parseMakeFly = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, MAKE_FLY);
