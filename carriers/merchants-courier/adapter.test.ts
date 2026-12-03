import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { MERCHANTS_COURIER } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: MERCHANTS_COURIER, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'MC0000000001', unknown: 'MC0000000417', referer: 'http://www.merchantscourier.in/tracking.html?awbno=MC0000000001' });
