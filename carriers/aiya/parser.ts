import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { aiyaStage, statusMap } from './status.js';

export const PROVIDER = 'AIYA International';
export const CARRIER = 'aiya';
export const AIYA_ORIGIN = 'https://aygj.kingtrans.net';

export const AIYA: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: AIYA_ORIGIN, stage: aiyaStage, statusMap };

export const normalizeAiyaNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** AIYA International's record for one waybill from its Kingtrans tracker. */
export const parseAiya = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, AIYA);
