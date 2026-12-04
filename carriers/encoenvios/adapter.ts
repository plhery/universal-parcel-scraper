import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Enco Envíos's host on Gelotra, whose guest tracker shows its logo. */
export const TENANT: GelotraTenant = {
  carrier: 'encoenvios', provider: 'Enco Envíos', host: 'encoenvios.gelotra.com', brand: 'ENCOENVIOS LOGÍSTICA Y TRANSPORTE S.A.S.',
};

export const adapter = gelotraAdapter(TENANT);
