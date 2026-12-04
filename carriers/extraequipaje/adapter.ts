import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** ExtraEquipaje's tracking form on ControlBox, which its website links. None of its guides has been seen found, so its rows go through the shared wording rules. */
export const EXTRAEQUIPAJE: ControlboxRastreoTenant = {
  carrier: 'extraequipaje',
  provider: 'ExtraEquipaje',
  base: 'https://cbone.controlbox.net/Extraequipaje/cbone/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(EXTRAEQUIPAJE);
