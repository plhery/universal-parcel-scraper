import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { jiehangStage, statusMap } from './status.js';

export const PROVIDER = 'Jiehang International Logistics';
export const CARRIER = 'jiehang';
export const JIEHANG_ORIGIN = 'http://xt.jiehang.net';

export const JIEHANG: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: JIEHANG_ORIGIN, stage: jiehangStage, statusMap };

export const normalizeJiehangNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Jiehang's record for one waybill from its Kingtrans tracker. */
export const parseJiehang = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, JIEHANG);
