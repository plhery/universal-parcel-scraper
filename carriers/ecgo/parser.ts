import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { ecgoStage, statusMap } from './status.js';

export const PROVIDER = 'ECGO Logistics';
export const CARRIER = 'ecgo';
export const ECGO_ORIGIN = 'https://ecgo.kingtrans.net';

export const ECGO: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: ECGO_ORIGIN, stage: ecgoStage, statusMap };

export const normalizeEcgoNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** ECGO Logistics' record for one waybill from its Kingtrans tracker. */
export const parseEcgo = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, ECGO);
