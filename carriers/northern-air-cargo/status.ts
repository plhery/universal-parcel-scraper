import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { avantageStatusMap } from '../aloha-air-cargo/status.js';
import statuses from './statuses.json' with { type: 'json' };

// The same theme words the same status codes as Aloha Air Cargo's tracker.
export const statusMap: CarrierStatusMap = avantageStatusMap(statuses.entries);
