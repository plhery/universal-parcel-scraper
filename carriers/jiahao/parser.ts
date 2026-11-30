import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { jiahaoStage, statusMap } from './status.js';

export const PROVIDER = 'Jiahao International';
export const CARRIER = 'jiahao';
export const JIAHAO_ORIGIN = 'https://jiahao.kingtrans.cn';

export const JIAHAO: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: JIAHAO_ORIGIN, stage: jiahaoStage, statusMap };

export const normalizeJiahaoNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Jiahao International's record for one waybill from its Kingtrans tracker. */
export const parseJiahao = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, JIAHAO);
