import type { AdapterFactory } from '../../core/adapter/index.js';
import { enviopackAdapter } from '../enviopack-ar/adapter.js';
import { ENVIOPACK_MX } from '../enviopack-ar/parser.js';

/** Envíopack México's tracker runs Envíopack Argentina's script against its own API. */
export const adapter: AdapterFactory = enviopackAdapter(ENVIOPACK_MX);
