import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { SKY_BLUE_EXPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: SKY_BLUE_EXPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'SB0000000001', unknown: 'SB0000000417', referer: 'https://skyblueex.com/tracking.html?txtawbno=SB0000000001' });
