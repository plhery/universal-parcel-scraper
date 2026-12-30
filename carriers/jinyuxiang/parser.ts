import type { HualeiTenant } from '../gzyl/hualei.js';
import { GZYL_ORIGIN, splitGzylRow } from '../gzyl/parser.js';
import { jinyuxiangStage } from './status.js';

export const PROVIDER = 'Jin Yu Xiang Logistics';
/**
 * Jin Yu Xiang's site opens GZYL's tenant of the Hualei platform for its
 * parcels, which writes its rows in GZYL's words: the host, the row splitting,
 * the scripted delivery row and the one-batch script are GZYL's.
 */
export const JINYUXIANG: HualeiTenant = {
  carrier: 'jinyuxiang', provider: PROVIDER, origin: GZYL_ORIGIN, stage: jinyuxiangStage, split: splitGzylRow,
  scriptedDelivery: true, oneBatch: true,
};
