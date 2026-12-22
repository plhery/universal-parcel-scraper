import type { Stage } from '../../core/status/index.js';

const stages = new Map<string, Stage>([
  // An empty container for the shipper to load.
  ['SENT TO SHIPPER', 'registered'],
  ['RECEIVED FROM SHIPPER', 'accepted'],
  ['LOAD FULL', 'in_transit'],
  ['DISCHARGE FULL', 'in_transit'],
  ['SENT TO CONSIGNEE', 'in_transit'],
  // The consignee sent the container back empty: the cargo is out of it.
  ['RECEIVED EMPTY', 'delivered'],
]);

export function scanStage(description: string): Stage | undefined {
  return stages.get(description.toUpperCase());
}
