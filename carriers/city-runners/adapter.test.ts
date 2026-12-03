import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { CITY_RUNNERS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: CITY_RUNNERS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'CR0000000001', unknown: 'CR0000000417', referer: 'https://cityrunners.net/tracking.html' });
