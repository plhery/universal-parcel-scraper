import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/**
 * Corrida do Tempo's tenant of the older ENOVO TMS courier portal, on its own route and with its own
 * not-found wording. No found page has been seen: its stylesheet styles the older version's result
 * card, which the shared reader reads, and any other page is a schema failure, never a not-found.
 */
export const TENANT: CourierPortalTenant = {
  carrier: 'corrida-do-tempo', provider: 'Corrida do Tempo', origin: 'https://corridadotempo.pt', path: '/seguir-servico',
  formNotFound: /^Nenhum serviço encontrado com o código indicado\.?$/,
  // The form's own example and the portal software's codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Corrida do Tempo service code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
