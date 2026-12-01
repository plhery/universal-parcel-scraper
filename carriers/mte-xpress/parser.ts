import type { CarrierResult } from '../../core/result/index.js';
import { parseShipLogic, type ShipLogicTenant } from './shiplogic.js';

export const PROVIDER = 'MTE Xpress';
export const PROVIDER_ID = 14;

/** MTE Xpress's portal on Ship Logic. */
export const MTE_XPRESS: ShipLogicTenant = { carrier: 'mte-xpress', provider: PROVIDER, providerId: PROVIDER_ID, api: 'api.portal.mtexpress.co.za' };

export const parseMteXpress = (payload: unknown, number: string): CarrierResult => parseShipLogic(payload, number, MTE_XPRESS);
