import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { knlStage, statusMap } from './status.js';

export const PROVIDER = 'KNL';
export const CARRIER = 'knl';
export const KNL_ORIGIN = 'https://cje56.kingtrans.net';

export const KNL: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: KNL_ORIGIN, stage: knlStage, statusMap };

export const normalizeKnlNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** KNL's record for one waybill from its Kingtrans tracker. */
export const parseKnl = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, KNL);
