import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from '../yinghui/kingtrans.js';
import { octopusStage, statusMap } from './status.js';

export const PROVIDER = 'Octopus Cross-Border Logistics';
export const CARRIER = 'octopus-logistics';
export const OCTOPUS_ORIGIN = 'https://bzy.kingtrans.net';

export const OCTOPUS: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: OCTOPUS_ORIGIN, stage: octopusStage, statusMap };

export const normalizeOctopusNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Octopus Cross-Border Logistics' record for one waybill from its Kingtrans tracker. */
export const parseOctopus = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, OCTOPUS);
