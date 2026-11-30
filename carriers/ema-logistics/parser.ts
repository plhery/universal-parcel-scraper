import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { emaStage, statusMap } from './status.js';

export const PROVIDER = 'EMA Logistics';
export const CARRIER = 'ema-logistics';
export const EMA_ORIGIN = 'https://ema56.kingtrans.net';

export const EMA: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: EMA_ORIGIN, stage: emaStage, statusMap };

export const normalizeEmaNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** EMA Logistics' record for one waybill from its Kingtrans tracker. */
export const parseEma = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, EMA);
