import type { AdapterFactory } from '../../core/adapter/index.js';
import { aliceAdapter, type AliceTenant } from './alicetms.js';

/** Esbjerg Gods' two AliceTMS companies: the main one and Esbjerg Gods Sjælland, which its site's header links separately. */
export const TENANT: AliceTenant = { carrier: 'esbjerg-gods', provider: 'Esbjerg Gods', companies: ['Esbjerg-gods', 'Esbjerg Gods Sjælland'] };

export const adapter: AdapterFactory = aliceAdapter(TENANT);
