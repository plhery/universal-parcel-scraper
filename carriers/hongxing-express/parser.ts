import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { hongxingStage, statusMap } from './status.js';

export const PROVIDER = 'Hongxing Yuntong';
export const CARRIER = 'hongxing-express';
export const HONGXING_ORIGIN = 'https://hxyt.kingtrans.cn';

export const HONGXING: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: HONGXING_ORIGIN, stage: hongxingStage, statusMap };

export const normalizeHongxingNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Hongxing Yuntong's record for one waybill from its Kingtrans tracker. */
export const parseHongxing = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, HONGXING);
