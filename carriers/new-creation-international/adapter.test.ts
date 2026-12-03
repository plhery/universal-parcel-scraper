import { describeXpresionTenant } from '../../testing/xpresionTenant.js';
import { adapter } from './adapter.js';
import { NEW_CREATION_INTERNATIONAL } from './parser.js';

// Invented numbers: the synthetic shipment's, and the one the live service answers as unknown.
describeXpresionTenant({ tenant: NEW_CREATION_INTERNATIONAL, adapter, fixtures: new URL('./fixtures/', import.meta.url),
  number: 'NC0000000001', unknown: 'NC0000000417', referer: 'https://ncintl.co.in/tracking.aspx?awbno=NC0000000001' });
