import type { AdapterFactory } from '../../core/adapter/index.js';
import { avantageAdapter, type AvantageTenant } from './avantage.js';
import { statusMap } from './status.js';

/** Aloha Air Cargo's tracker on its site's avantage theme; its waybills begin with 687. */
export const TENANT: AvantageTenant = {
  carrier: 'aloha-air-cargo', provider: 'Aloha Air Cargo', prefix: '687',
  site: 'https://www.alohaaircargo.com', theme: 'avantage-aac', zone: 'Pacific/Honolulu', statusMap,
};

export const adapter: AdapterFactory = avantageAdapter(TENANT);
