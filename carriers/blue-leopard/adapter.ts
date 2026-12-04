/**
 * Blue Leopard (深圳市蓝豹云仓供应链有限公司) runs a tenant of the LinkL (领科) logistics system at
 * `lby.linkl.com.cn`, whose sign-in page shows its 蓝豹云仓 logo;
 * the shared reader in `../chijie-cross-border/linkl.ts` reads it.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const BLUE_LEOPARD: LinklSite = {
  carrier: 'blue-leopard',
  provider: 'Blue Leopard',
  origin: 'https://lby.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(BLUE_LEOPARD);
