import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { PCS_WORLDWIDE_EXPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: PCS_WORLDWIDE_EXPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'PC0000000001', unknown: 'PC0000000417', referer: 'http://www.pcsexp.in/tracking.html?awbno=PC0000000001' });
