import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { TWN_LOGISTICS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: TWN_LOGISTICS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'TW0000000001', unknown: 'TW0000000417', referer: 'https://twnlog.com/tracking.html?awbno=TW0000000001' });
