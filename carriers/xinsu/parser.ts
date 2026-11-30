import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { statusMap, xinsuStage } from './status.js';

export const PROVIDER = 'Xinsu International';
export const CARRIER = 'xinsu';
export const XINSU_ORIGIN = 'https://xinsu.kingtrans.net';

export const XINSU: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: XINSU_ORIGIN, stage: xinsuStage, statusMap };

export const normalizeXinsuNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Xinsu International's record for one waybill from its Kingtrans tracker. */
export const parseXinsu = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, XINSU);
