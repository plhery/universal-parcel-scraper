import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { SHIPZII } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: SHIPZII, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'SZ0000000001', unknown: 'SZ0000000417', referer: 'https://shipezii.com/tracking.html' });
