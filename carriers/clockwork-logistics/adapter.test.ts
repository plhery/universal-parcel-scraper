import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { CLOCKWORK_LOGISTICS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: CLOCKWORK_LOGISTICS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'CW0000000001', unknown: 'CW0000000417', referer: 'https://clockworklogistics.net/tracking.html?awbno=CW0000000001' });
