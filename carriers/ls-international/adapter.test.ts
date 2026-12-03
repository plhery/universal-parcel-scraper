import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { LS_INTERNATIONAL } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: LS_INTERNATIONAL, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'LS0000000001', unknown: 'LS0000000417', referer: 'https://lsinternational.in/home/tracking?awbno=LS0000000001' });
