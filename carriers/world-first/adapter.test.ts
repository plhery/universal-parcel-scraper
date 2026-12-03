import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { WORLD_FIRST } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: WORLD_FIRST, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'WF0000000001', unknown: 'WF0000000417', referer: 'https://worldfirst.in/tracking.html?awbno=WF0000000001' });
