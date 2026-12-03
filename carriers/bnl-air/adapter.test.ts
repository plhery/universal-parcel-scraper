import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { BNL_AIR } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: BNL_AIR, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'BN0000000001', unknown: 'BN0000000417', referer: 'http://www.bnlair.in/tracking.html?awbno=BN0000000001' });
