import type { HualeiTenant } from '../gzyl/hualei.js';
import { claEnglish, claStage } from './status.js';

export const PROVIDER = 'CLA';
export const CLA_ORIGIN = 'http://www.claexpress.com:8082';

/** The warehouse's rows are placed at its airport's code, "can" for Guangzhou's. */
const splitClaRow = (content: string, location: string) => ({ content, location: /^can$/i.test(location.trim()) ? 'Guangzhou, China' : location });

// The rows worded in Chinese, alone or beside English, are the line's own, on the platform's Beijing clock. A row in
// another language is a partner's abroad, whose clock the record does not name.
export const CLA: HualeiTenant = {
  carrier: 'cla', provider: PROVIDER, origin: CLA_ORIGIN, stage: claStage, english: claEnglish, split: splitClaRow,
  clock: ({ content }) => (/\p{Script=Han}/u.test(content) ? 'platform' : 'wall'),
};
