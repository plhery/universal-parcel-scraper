import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { GP_SUPPLY_CHAIN } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: GP_SUPPLY_CHAIN, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'GS0000000001', unknown: 'GS0000000417', referer: 'https://customer.gpsupplychain.com/tracking.aspx?txtAwb=GS0000000001' });
