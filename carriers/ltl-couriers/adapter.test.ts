import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { LTL_COURIERS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: LTL_COURIERS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'LT0000000001', unknown: 'LT0000000417', referer: 'https://ltlexpress.in/tracking.html' });
