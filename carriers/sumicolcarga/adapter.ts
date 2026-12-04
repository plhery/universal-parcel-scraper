import { gelotraAdapter, type GelotraTenant } from '../redecarga/gelotra.js';

/** Sumicolcarga's host on Gelotra, whose guest tracker shows the firm's registered name. */
export const TENANT: GelotraTenant = {
  carrier: 'sumicolcarga', provider: 'Sumicolcarga', host: 'sumicarga.gelotra.com', brand: 'EMPRESA DE TRANSPORTE SUMINISTROS COLCARGA S.A.S.',
};

export const adapter = gelotraAdapter(TENANT);
