import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { CHIPS_INTERNATIONAL } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: CHIPS_INTERNATIONAL, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'CI0000000001', unknown: 'CI0000000417', referer: 'https://chipsinternational.in/tracking.html?awbno=CI0000000001' });
