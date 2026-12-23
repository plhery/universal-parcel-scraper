import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The flags Melhor Rastreio files every event under, with the stage each gives an event whose wording the
 * map does not list. A flag is coarse: ONROUTE also covers a parcel waiting for collection and a delivery
 * put off, so the wording comes first.
 */
export const MELHOR_ENVIO_FLAGS: Readonly<Record<string, Stage | null>> = {
  ADDED: 'registered',
  PREPOSTING: 'registered',
  POSTING: 'registered',
  POSTED: 'accepted',
  MOVEMENT: 'in_transit',
  ONROUTE: 'out_for_delivery',
  DELIVERED: 'delivered',
  WARNING: 'exception',
  ROUTEWARNING: 'failed_attempt',
  // A refusal, a request to stop the delivery and the way back: the sender does not have the parcel yet.
  REVERSE: 'exception',
  RETURNED: 'returned',
  BADMOVEMENT: 'exception',
  // A correction of the event before it, and the schema's placeholder.
  INFO: null,
  DEFAULT: null,
};

/**
 * The one title Melhor Rastreio gives several delivery failures, each told apart by its explanation: the
 * event's wording is the title and the explanation, as the tracker shows them.
 */
export const MELHOR_ENVIO_REASONED_TITLE = 'A entrega não pode ser efetuada';

/** Whether an event is a parcel on its way back in words that do not name the sender: given back to Correios, which carries it. */
export const melhorEnvioGoesBack = (wording: string): boolean => normalizeStatusWording(wording) === 'seu pacote foi devolvido aos correios';

type Entry = { code: string; wording: string; stage: string | null; note?: string };
const ENTRIES = statuses.entries as Entry[];
const BY_CODE = new Map(ENTRIES.map((entry) => [`${entry.code}\n${normalizeStatusWording(entry.wording)}`, entry.stage as Stage | null]));
// A wording the tracker files under another flag than recorded keeps its stage, the wording saying more,
// unless the map gives it different stages under different flags.
const BY_WORDING = new Map<string, Stage | null>();
const SPLIT = new Set<string>();
for (const entry of ENTRIES) {
  const key = normalizeStatusWording(entry.wording);
  if (BY_WORDING.has(key) && BY_WORDING.get(key) !== entry.stage) SPLIT.add(key);
  BY_WORDING.set(key, entry.stage as Stage | null);
}
for (const key of SPLIT) BY_WORDING.delete(key);

/** The recorded stage, null for a recorded gap, undefined for a wording the map does not list. */
function listed(code: string | null, wording: string): Stage | null | undefined {
  const key = normalizeStatusWording(wording);
  const coded = `${code}\n${key}`;
  if (code !== null && BY_CODE.has(coded)) return BY_CODE.get(coded);
  return BY_WORDING.has(key) ? BY_WORDING.get(key) : undefined;
}

/**
 * An event's stage: its flag and wording as recorded, else its wording under any flag, else its flag. Null
 * for a notice, a correction or an event Melhor Rastreio has not worded yet, which keep the stage before.
 */
export function melhorEnvioStage(flag: string, wording: string): Stage | null {
  const stage = listed(flag, wording);
  if (stage !== undefined) return stage;
  return Object.hasOwn(MELHOR_ENVIO_FLAGS, flag) ? MELHOR_ENVIO_FLAGS[flag]! : null;
}

const GAPS: IntentionalStatusGap[] = [
  { code: 'INFO', note: 'Says the event before it was wrong; the parcel keeps the stage it had.' },
  { code: 'DEFAULT', note: 'The schema\'s placeholder flag; the parcel keeps the stage it had.' },
  ...ENTRIES.filter((entry) => entry.stage === null && entry.code !== 'INFO')
    .map((entry) => ({ code: entry.code, wording: normalizeStatusWording(entry.wording), note: entry.note! })),
];

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const stage = listed(code, wording);
    if (stage !== undefined) return stage ?? undefined;
    return code !== null && Object.hasOwn(MELHOR_ENVIO_FLAGS, code) ? MELHOR_ENVIO_FLAGS[code] ?? undefined : undefined;
  },
  gaps: GAPS,
  wholeWording: true,
};
