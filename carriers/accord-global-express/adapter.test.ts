import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { ACCORD_GLOBAL_EXPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: ACCORD_GLOBAL_EXPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'AG0000000001', unknown: 'AG0000000417', referer: 'https://accordglobalexpress.com/Track.html?txtawbno=AG0000000001' });
