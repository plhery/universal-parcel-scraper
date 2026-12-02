import type { AdapterFactory } from '../../core/adapter/index.js';
import { eccangAdapter, eccangPlainTenant } from './eccang.js';

/** Sumtom's ECCANG order system, read as the platform's page; no number layout or wording of its own has been seen. */
export const TENANT = eccangPlainTenant('sumtom', 'Sumtom', 'http://119.23.34.110:8088');

export const adapter: AdapterFactory = eccangAdapter(TENANT);
