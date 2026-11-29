import { kdfeiAdapter, type KdfeiSite } from '../ztcce/kdfei.js';
import { statusMap } from './status.js';

/** Suyou on the kdfei platform: tenant `ak`, its waybill page, and the warehouse its waybills start from. */
export const SUYOU: KdfeiSite = {
  carrier: 'suyoukd',
  provider: 'Suyou International Express',
  tenant: 'ak',
  page: 'https://suyoukd.com/index.php?m=content&c=index&a=lists&catid=19',
  // Cherry Hill, New Jersey: the warehouse the rows call 美国纽约仓库, the New York warehouse.
  warehouses: { 'Cherry Hill': 'America/New_York' },
  statusMap,
};

export const adapter = kdfeiAdapter(SUYOU);
