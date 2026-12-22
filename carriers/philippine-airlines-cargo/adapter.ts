import { createIcmsAdapter } from '../garuda-indonesia-cargo/adapter.js';
import { CSC_RSA_DV_2 } from './certificate.js';
import { pal, parseTracking } from './parser.js';

export const adapter = createIcmsAdapter(pal, parseTracking, { origin: 'https://cargo.pal.com.ph', intermediates: [CSC_RSA_DV_2] });
