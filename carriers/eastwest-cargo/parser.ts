import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Eastwest Cargo Services's Courier Navigator host, which its tracking page searches. */
export const EASTWEST_CARGO: NavigatorTenant = { carrier: 'eastwest-cargo', name: 'Eastwest Cargo Services', host: 'eastwest.couriernavigator-secure.com' };

export const normalizeEastwestCargoNumber = (raw: string): string => navigatorNumber(EASTWEST_CARGO, raw);

export const parseEastwestCargo = (body: string, raw: string): CarrierResult => parseNavigator(EASTWEST_CARGO, body, raw);
