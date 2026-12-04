/**
 * Lensen International (联昇国际) runs a tenant of the LinkL (领科) logistics system at
 * `ls.linkl.com.cn`, whose sign-in page shows its logo and links back to lensenair.com;
 * the shared reader in `../chijie-cross-border/linkl.ts` reads it.
 */
import { linklAdapter, type LinklSite } from '../chijie-cross-border/linkl.js';
import { statusMap } from './status.js';

export const LENSEN: LinklSite = {
  carrier: 'lensen-international',
  provider: 'Lensen',
  origin: 'https://ls.linkl.com.cn',
  statusMap,
};

export const adapter = linklAdapter(LENSEN);
