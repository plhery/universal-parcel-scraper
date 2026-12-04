import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** Jireh Ze-Al's tracking form on ControlBox, which its website links. None of its guides has been seen found, so its rows go through the shared wording rules. */
export const JIREH_ZE_AL: ControlboxRastreoTenant = {
  carrier: 'jireh-ze-al',
  provider: 'Jireh Ze-Al',
  base: 'https://cbone.controlbox.net/JIREHZEAL/cbone/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(JIREH_ZE_AL);
