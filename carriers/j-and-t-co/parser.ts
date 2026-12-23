import type { JAndTPhoneNetwork } from './official.js';
import { stages } from './status.js';

export const J_AND_T_CO: JAndTPhoneNetwork = {
  ...stages,
  id: 'j-and-t-co',
  provider: 'J&T Express Colombia',
  country: 'CO',
  // The waybills its lookup takes: JTC and twelve digits.
  number: /^JTC\d{12}$/,
  layout: 'J&T Express Colombia waybills are JTC and twelve digits',
};
