import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { UNITI_COURIER } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: UNITI_COURIER, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'UC0000000001', unknown: 'UC0000000417', referer: 'https://uniticourier.com/tracking.html?txtawbno=UC0000000001' });
