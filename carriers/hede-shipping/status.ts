import type { Stage } from '../../core/status/index.js';

const loadedMovements = new Map<string, Stage>([
  ['RBS', 'accepted'],
  ['LOB', 'in_transit'],
  ['DIS', 'in_transit'],
  ['DTC', 'in_transit'],
]);

export function scanStage(code: string, loadState: unknown): Stage | undefined {
  // The consignee returned the container empty: the cargo of that voyage is out of it.
  if (code === 'RBC') return 'delivered';
  return loadState === 'F' ? loadedMovements.get(code) : undefined;
}
