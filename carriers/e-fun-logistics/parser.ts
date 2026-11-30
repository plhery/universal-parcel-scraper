import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { eFunStage, statusMap } from './status.js';

export const PROVIDER = 'E-FUN Logistics';
export const CARRIER = 'e-fun-logistics';
export const EFUN_ORIGIN = 'https://shyf.kingtrans.cn';

export const EFUN: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: EFUN_ORIGIN, stage: eFunStage, statusMap };

export const normalizeEFunNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** E-FUN Logistics' record for one waybill from its Kingtrans tracker. */
export const parseEFun = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, EFUN);
