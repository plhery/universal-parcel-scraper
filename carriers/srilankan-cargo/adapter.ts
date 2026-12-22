import { recognizesAirWaybills } from '../../core/adapter/airWaybill.js';
import { icargoNeoAdapter } from '../china-airlines-cargo/icargoNeo.js';
import { srilankanPortal } from './parser.js';

export const adapter = recognizesAirWaybills(icargoNeoAdapter(srilankanPortal));
