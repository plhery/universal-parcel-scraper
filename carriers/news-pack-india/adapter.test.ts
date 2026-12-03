import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { NEWS_PACK_INDIA } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: NEWS_PACK_INDIA, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'NP0000000001', unknown: 'NP0000000417', referer: 'https://newspackindia.com/track-now/' });
