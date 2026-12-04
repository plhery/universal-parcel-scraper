import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** Abecargo Express's tracking form on ControlBox, which its website links. None of its guides has been seen found, so its rows go through the shared wording rules. */
export const ABECARGO_EXPRESS: ControlboxRastreoTenant = {
  carrier: 'abecargo-express',
  provider: 'Abecargo Express',
  base: 'https://cbone.controlbox.net/AbeCargo/cbone/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(ABECARGO_EXPRESS);
