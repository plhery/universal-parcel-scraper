import type { AdapterFactory } from '../../core/adapter/index.js';
import { aliceAdapter, type AliceTenant } from '../esbjerg-gods/alicetms.js';

/** TJW Fragt's AliceTMS company, under Rømming Dankurér's name. */
export const TENANT: AliceTenant = { carrier: 'tjw-fragt', provider: 'TJW Fragt', companies: ['romming'] };

export const adapter: AdapterFactory = aliceAdapter(TENANT);
