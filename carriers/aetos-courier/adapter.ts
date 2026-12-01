import { statusMap, tasStage } from '../tas-courier/status.js';
import { PEGASUS_VOUCHER, pegasusAdapter, type PegasusTenant } from '../tas-courier/pegasus.js';

/** Aetos Courier's voucher search on Pegasus Hermes, with its own column titles. */
export const TENANT: PegasusTenant = {
  carrier: 'aetos-courier', provider: 'Aetos Courier', origin: 'https://aetoscourier.e-anaptixi.gr',
  columns: { voucher: 'Voucher', status: 'Κατάσταση' },
  number: PEGASUS_VOUCHER, numberHint: 'letters and digits, with a digit',
  stage: tasStage, statusMap,
};

// No recognition: no detection rule offers Aetos Courier for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TENANT);
