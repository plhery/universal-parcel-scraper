import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { ausdirectStage, statusMap } from './status.js';

export const PROVIDER = 'Ausdirect';
export const CARRIER = 'ausdirect';
export const AUSDIRECT_ORIGIN = 'https://ausdirect.kingtrans.net';

export const AUSDIRECT: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: AUSDIRECT_ORIGIN, stage: ausdirectStage, statusMap };

export const normalizeAusdirectNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Ausdirect's record for one waybill from its Kingtrans tracker. */
export const parseAusdirect = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, AUSDIRECT);
