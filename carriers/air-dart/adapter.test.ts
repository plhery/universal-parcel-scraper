import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { AIR_DART } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: AIR_DART, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'AD0000000001', unknown: 'AD0000000417', referer: 'https://airdartlogistics.com/tracking/index.html' });
