import { PEGASUS_VOUCHER, pegasusAdapter, type PegasusTenant } from '../tas-courier/pegasus.js';
import { kangaStage, statusMap } from './status.js';

/** Kanga Services' voucher search on Pegasus Hermes, with its own site and wordings. */
export const TENANT: PegasusTenant = {
  carrier: 'kanga-services', provider: 'Kanga Services', origin: 'https://web.kanga.gr',
  columns: { voucher: 'Voucher', status: 'Κατάσταση' },
  number: PEGASUS_VOUCHER, numberHint: 'letters and digits, with a digit',
  stage: kangaStage, statusMap,
};

// No recognition: no detection rule offers Kanga Services for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TENANT);
