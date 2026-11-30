import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { hstExpressStage, statusMap } from './status.js';

export const PROVIDER = 'HST Express';
export const CARRIER = 'hst-express';
export const HST_EXPRESS_ORIGIN = 'https://hst56.kingtrans.cn';

export const HST_EXPRESS: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: HST_EXPRESS_ORIGIN, stage: hstExpressStage, statusMap };

export const normalizeHstExpressNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** HST Express's record for one waybill from its Kingtrans tracker. */
export const parseHstExpress = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, HST_EXPRESS);
