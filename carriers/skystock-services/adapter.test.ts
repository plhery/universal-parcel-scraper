import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { SKYSTOCK_SERVICES } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: SKYSTOCK_SERVICES, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'SK0000000001', unknown: 'SK0000000417', referer: 'https://skystockservices.in/tracking.html' });
