import { statusMap, tasStage } from '../tas-courier/status.js';
import { PEGASUS_VOUCHER, pegasusAdapter, type PegasusTenant } from '../tas-courier/pegasus.js';

/** Skyex Bioex's voucher search on Pegasus Hermes, with its own column titles. */
export const TENANT: PegasusTenant = {
  carrier: 'skyex-gr', provider: 'Skyex Bioex', origin: 'https://skyex.gr',
  columns: { voucher: 'VOUCHER', status: 'ΚΑΤΑΣΤΑΣΗ ΑΠΟΣΤΟΛΗΣ' },
  number: PEGASUS_VOUCHER, numberHint: 'letters and digits, with a digit',
  stage: tasStage, statusMap,
};

// No recognition: no detection rule offers Skyex Bioex for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TENANT);
