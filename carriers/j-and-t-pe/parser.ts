import type { JAndTPhoneNetwork } from '../j-and-t-co/official.js';
import { stages } from './status.js';

export const J_AND_T_PE: JAndTPhoneNetwork = {
  ...stages,
  id: 'j-and-t-pe',
  provider: 'J&T Express Peru',
  country: 'PE',
  // The waybills its lookup takes: JPE and twelve digits.
  number: /^JPE\d{12}$/,
  layout: 'J&T Express Peru waybills are JPE and twelve digits',
};
