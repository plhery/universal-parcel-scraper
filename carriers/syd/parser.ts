import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { statusMap, sydStage } from './status.js';

export const PROVIDER = 'SYD Express';
export const CARRIER = 'syd';
export const SYD_ORIGIN = 'https://sud.kingtrans.cn';

export const SYD: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: SYD_ORIGIN, stage: sydStage, statusMap };

export const normalizeSydNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** SYD Express's record for one waybill from its Kingtrans tracker. */
export const parseSyd = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, SYD);
