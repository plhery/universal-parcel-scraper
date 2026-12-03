import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { GLOBAL_EXPRESS_IN } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: GLOBAL_EXPRESS_IN, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'GE0000000001', unknown: 'GE0000000417', referer: 'https://globalexpresslogistic.com/tracking.html?txtawbno=GE0000000001' });
