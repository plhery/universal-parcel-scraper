/**
 * Minxiang International (深圳市民祥国际物流有限公司) runs a tenant of the LinkL (领科) logistics system at
 * `mx.linkl.com.cn`, whose sign-in page shows its logo;
 * the shared reader in `../chijie-cross-border/linkl.ts` reads it.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const MINXIANG: LinklSite = {
  carrier: 'minxiang-international',
  provider: 'Minxiang',
  origin: 'https://mx.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(MINXIANG);
