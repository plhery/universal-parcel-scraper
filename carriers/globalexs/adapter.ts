import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** Globalexs's tracking form on ControlBox, which its website links. None of its guides has been seen found, so its rows go through the shared wording rules. */
export const GLOBALEXS: ControlboxRastreoTenant = {
  carrier: 'globalexs',
  provider: 'Globalexs',
  base: 'https://cbone.controlbox.net/GLOBALEXSPAQUETERIA/cbone/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(GLOBALEXS);
