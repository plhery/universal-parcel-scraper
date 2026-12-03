import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { D_SQUARE_LOGISTICS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: D_SQUARE_LOGISTICS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'DS0000000001', unknown: 'DS0000000417', referer: 'https://dsquare.co.in/track-your-shipment.html?txtawbno=DS0000000001' });
