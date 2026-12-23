import { jAndTPhoneStages } from '../j-and-t-co/status.js';
import statuses from './statuses.json' with { type: 'json' };

export const stages = jAndTPhoneStages(statuses.entries);
export const { statusMap } = stages;
