import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { SSS_XPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: SSS_XPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'SX0000000001', unknown: 'SX0000000417', referer: 'https://sssxpress.in/tracking.html?awbno=SX0000000001' });
