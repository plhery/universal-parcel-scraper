import { statusMap, tasStage } from '../tas-courier/status.js';
import { PEGASUS_VOUCHER, pegasusAdapter, type PegasusTenant } from '../tas-courier/pegasus.js';

/** City Courier's voucher search on Pegasus Hermes, with its own column titles. */
export const TENANT: PegasusTenant = {
  carrier: 'city-courier-gr', provider: 'City Courier', origin: 'https://www.citycourier.gr',
  columns: { voucher: 'Αρ. αποστολής', status: 'Κατάσταση' },
  estimate: { column: 'Εκτιμώμενη Ημ/νια Παράδοσης', field: 'estimatedDeliveryDate' },
  number: PEGASUS_VOUCHER, numberHint: 'letters and digits, with a digit',
  stage: tasStage, statusMap,
};

// No recognition: no detection rule offers City Courier for a number, so preflight never asks it.
export const adapter = pegasusAdapter(TENANT);
