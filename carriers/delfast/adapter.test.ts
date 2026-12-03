import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { DELFAST } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: DELFAST, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'DF0000000001', unknown: 'DF0000000417', referer: 'https://delfast.online/tracking.html?tracking_id=DF0000000001' });
