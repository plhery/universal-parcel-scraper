/**
 * Chijie Cross-border's parcel query, on its site cjk56.com, opens `cjkj.linkl.com.cn/tracking/result.html?nos=<number>`,
 * the firm's tenant of the LinkL (领科) logistics system, read by the shared reader in `linkl.ts`.
 */
import { linklAdapter, type LinklSite } from './linkl.js';
import { statusMap } from './status.js';

export const CHIJIE: LinklSite = {
  carrier: 'chijie-cross-border',
  provider: 'Chijie Cross-border',
  origin: 'https://cjkj.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(CHIJIE);
