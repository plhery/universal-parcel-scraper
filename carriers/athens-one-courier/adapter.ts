import { statusMap, tasStage } from '../tas-courier/status.js';
import { PEGASUS_VOUCHER, pegasusAdapter, type PegasusTenant } from '../tas-courier/pegasus.js';

/** Athens One Courier's voucher search on Pegasus Hermes, with its own column titles. */
export const TENANT: PegasusTenant = {
  carrier: 'athens-one-courier', provider: 'Athens One Courier', origin: 'https://ao.e-anaptixi.gr',
  columns: { voucher: 'Voucher', status: 'Κατάσταση' },
  number: PEGASUS_VOUCHER, numberHint: 'letters and digits, with a digit',
  stage: tasStage, statusMap,
};

// No recognition: no detection rule offers Athens One Courier for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TENANT);
