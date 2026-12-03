import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * SmartKargo's e-commerce event codes, as EcomTracking's table writes them before each wording
 * ("DDL - The Shipment is delivered (DRIVER RELEASE)"). Kart2Door's page lists the wordings alone,
 * with the code only on the newest event, so a wording without a code is read whole; statuses.json
 * writes the town, airport or date a wording names as <town>, <airport> or <date>.
 */
const STAGED = statuses.entries.flatMap((entry) => (typeof entry.stage === 'string' ? [{ ...entry, stage: entry.stage as Stage }] : []));
const CODES: ReadonlyMap<string, Stage> = new Map(STAGED.map((entry) => [entry.code, entry.stage]));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORDINGS = STAGED.map((entry) => ({
  pattern: new RegExp(`^${normalizeStatusWording(entry.wording).split(/<[a-z]+>/).map(escape).join('.+')}$`),
  stage: entry.stage,
}));

/** An event's stage by its code, else by its whole wording, without the full stop a list adds. */
export function ecomTrackingStage(code: string | null, wording: string): Stage | undefined {
  if (code) return CODES.get(code);
  const text = normalizeStatusWording(wording).replace(/\.$/, '');
  return WORDINGS.find((entry) => entry.pattern.test(text))?.stage;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => ecomTrackingStage(code, wording),
  gaps: [],
  wholeWording: true,
};
