import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { huaweiYinxiangStage, statusMap } from './status.js';

export const PROVIDER = 'Huawei Yinxiang';
export const CARRIER = 'huawei-yinxiang';
export const HUAWEI_YINXIANG_ORIGIN = 'https://hwyx.kingtrans.net';

export const HUAWEI_YINXIANG: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: HUAWEI_YINXIANG_ORIGIN, stage: huaweiYinxiangStage, statusMap };

export const normalizeHuaweiYinxiangNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Huawei Yinxiang's record for one waybill from its Kingtrans tracker. */
export const parseHuaweiYinxiang = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, HUAWEI_YINXIANG);
