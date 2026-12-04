import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** Costa Courier's tracking form on ControlBox, which its website links. None of its guides has been seen found, so its rows go through the shared wording rules. */
export const COSTA_COURIER: ControlboxRastreoTenant = {
  carrier: 'costa-courier',
  provider: 'Costa Courier',
  base: 'https://cbone.controlbox.net/costacourier/cbone/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(COSTA_COURIER);
