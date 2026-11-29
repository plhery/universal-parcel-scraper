import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransTenant } from './kingtrans.js';
import { statusMap, yinghuiStage } from './status.js';

export const PROVIDER = 'Yinghui International';
export const CARRIER = 'yinghui';
export const YINGHUI_ORIGIN = 'https://yinghui.kingtrans.net';

export const YINGHUI: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: YINGHUI_ORIGIN, stage: yinghuiStage, statusMap };

export const normalizeYinghuiNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Yinghui's record for one waybill from its Kingtrans tracker. */
export const parseYinghui = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, YINGHUI);
