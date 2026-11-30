import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { ecgStage, statusMap } from './status.js';

export const PROVIDER = 'ECG Express';
export const CARRIER = 'ecg-express';
export const ECG_ORIGIN = 'https://ecg.kingtrans.cn';

export const ECG: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: ECG_ORIGIN, stage: ecgStage, statusMap };

export const normalizeEcgNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** ECG Express's record for one waybill from its Kingtrans tracker. */
export const parseEcg = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, ECG);
