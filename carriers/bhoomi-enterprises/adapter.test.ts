import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { BHOOMI_ENTERPRISES } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: BHOOMI_ENTERPRISES, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'BE0000000001', unknown: 'BE0000000417', referer: 'https://bhoomi-enterprises.in/Tracking.html?awbno=BE0000000001' });
