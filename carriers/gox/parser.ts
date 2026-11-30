import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { goxStage, statusMap } from './status.js';

export const PROVIDER = 'GOX';
export const CARRIER = 'gox';
export const GOX_ORIGIN = 'https://gxgj.kingtrans.net';

export const GOX: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: GOX_ORIGIN, stage: goxStage, statusMap };

export const normalizeGoxNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** GOX's record for one waybill from its Kingtrans tracker. */
export const parseGox = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, GOX);
