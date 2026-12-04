/**
 * CNYT (深圳市菜鸟运通国际货运代理有限公司): its site cainiaoyuntong.com links its tenant of the LinkL (领科) logistics
 * system at `cnyt.linkl.com.cn`, read by the shared reader in `../chijie-cross-border/linkl.ts`.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const CNYT: LinklSite = {
  carrier: 'cnyt',
  provider: 'CNYT',
  origin: 'https://cnyt.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(CNYT);
