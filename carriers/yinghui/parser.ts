import type { CarrierResult } from '../../core/result/index.js';
import { normalizeKingtransNumber, parseKingtransRecord, type KingtransClock, type KingtransTenant } from './kingtrans.js';
import { statusMap, yinghuiStage } from './status.js';

export const PROVIDER = 'Yinghui International';
export const CARRIER = 'yinghui';
export const YINGHUI_ORIGIN = 'https://yinghui.kingtrans.net';

const CHINA_OFFSET_MS = 8 * 3_600_000;
// Where the vessel is and when it should call: the staff write these in China, whatever sea or port the row is placed at.
const VOYAGE = /目前位于|预计.*(?:到港|到达|离港)/u;

/**
 * A row's clock. Yinghui's rows are imported, and the import turned every wall clock to UTC from China's, those of the
 * port and of DHL abroad too: a day without an hour reads 16:00 the day before. Eight hours on, each is its writer's
 * wall clock again. The platform's own step (进入分拨中心) is timed to the second and already on China's clock.
 */
export function yinghuiClock(written: string, description: string): KingtransClock {
  if (!written.endsWith(':00')) return { local_time: written };
  const local = new Date(Date.parse(`${written}Z`) + CHINA_OFFSET_MS).toISOString().slice(0, 19);
  return VOYAGE.test(description)
    ? { local_time: local, time: `${local}+08:00`, time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' } : { local_time: local };
}

export const YINGHUI: KingtransTenant = { carrier: CARRIER, provider: PROVIDER, origin: YINGHUI_ORIGIN, stage: yinghuiStage, statusMap,
  clock: yinghuiClock };

export const normalizeYinghuiNumber = (raw: string): string => normalizeKingtransNumber(raw, PROVIDER);
/** Yinghui's record for one waybill from its Kingtrans tracker. */
export const parseYinghui = (xml: string, number: string): CarrierResult => parseKingtransRecord(xml, number, YINGHUI);
