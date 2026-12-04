/**
 * Maidatong International (深圳市迈达通国际物流有限公司) runs a tenant of the LinkL (领科) logistics system at
 * `mdt.linkl.com.cn`, whose sign-in page shows its logo and full name;
 * the shared reader in `../chijie-cross-border/linkl.ts` reads it.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const MAIDATONG: LinklSite = {
  carrier: 'maidatong',
  provider: 'Maidatong',
  origin: 'https://mdt.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(MAIDATONG);
