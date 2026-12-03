import type { AdapterFactory } from '../../core/adapter/index.js';
import { avantageAdapter, type AvantageTenant } from '../aloha-air-cargo/avantage.js';
import { statusMap } from './status.js';

/** Northern Air Cargo's tracker on its site's avantage theme, Aloha Air Cargo's; its waybills begin with 345. */
export const TENANT: AvantageTenant = {
  carrier: 'northern-air-cargo', provider: 'Northern Air Cargo', prefix: '345',
  site: 'https://www.nac.aero', theme: 'avantage-nac', zone: 'America/Anchorage', statusMap,
};

export const adapter: AdapterFactory = avantageAdapter(TENANT);
