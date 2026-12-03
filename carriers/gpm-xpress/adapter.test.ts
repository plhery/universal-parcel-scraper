import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { GPM_XPRESS } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: GPM_XPRESS, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'GP0000000001', unknown: 'GP0000000417', referer: 'https://track.gpmxps.com/?tracking_id=GP0000000001' });
