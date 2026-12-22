import { recognizesAirWaybills } from '../../core/adapter/airWaybill.js';
import { icargoNeoAdapter } from './icargoNeo.js';
import { chinaAirlinesPortal } from './parser.js';

export const adapter = recognizesAirWaybills(icargoNeoAdapter(chinaAirlinesPortal));
