/**
 * Mingyu Logistics (深圳铭宇国际物流有限公司) runs a tenant of the LinkL (领科) logistics system at
 * `my.linkl.com.cn`, whose sign-in page shows its logo;
 * the shared reader in `../chijie-cross-border/linkl.ts` reads it.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const MINGYU: LinklSite = {
  carrier: 'mingyu-logistics',
  provider: 'Mingyu',
  origin: 'https://my.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(MINGYU);
