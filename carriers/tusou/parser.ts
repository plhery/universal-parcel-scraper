import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { statusMap, tusouStage } from './status.js';

export const PROVIDER = 'Tusou';
export const CARRIER = 'tusou';
export const TUSOU_ORIGIN = 'https://tusou.kingtrans.net';

export const TUSOU: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: TUSOU_ORIGIN, stage: tusouStage, statusMap };

export const normalizeTusouNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Tusou's record for one waybill from its Kingtrans tracker. */
export const parseTusou = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, TUSOU);
