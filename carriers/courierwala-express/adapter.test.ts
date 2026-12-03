import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { COURIERWALA_EXPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: COURIERWALA_EXPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'CE0000000001', unknown: 'CE0000000417', referer: 'https://courierwalaexpress.in/track-shipment.html?txtawbno=CE0000000001' });
