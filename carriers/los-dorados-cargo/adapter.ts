import { controlboxRastreoAdapter, type ControlboxRastreoTenant } from '../vimenpaq/rastreo.js';
import { statusMap } from './status.js';

/** Los Dorados Cargo's tracking form on ControlBox, which its website links. Its rows have been seen. */
export const LOS_DORADOS_CARGO: ControlboxRastreoTenant = {
  carrier: 'los-dorados-cargo',
  provider: 'Los Dorados Cargo',
  base: 'https://losdorados.controlbox.net/app/rastreo/',
  statusMap,
};

export const adapter = controlboxRastreoAdapter(LOS_DORADOS_CARGO);
