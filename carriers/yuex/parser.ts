import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { yuexStage, statusMap } from './status.js';

export const PROVIDER = 'YUEX Logistics';
export const CARRIER = 'yuex';
export const YUEX_ORIGIN = 'https://yx.kingtrans.net';

export const YUEX: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: YUEX_ORIGIN, stage: yuexStage, statusMap };

export const normalizeYuexNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** YUEX Logistics's record for one waybill from its Kingtrans tracker. */
export const parseYuex = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, YUEX);
