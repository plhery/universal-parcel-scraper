import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map(statuses.entries.map(row => [normalizeStatusWording(row.wording), row.stage as Stage]));

// A native delivery scan appends the signer and an identity value after this action.
const DELIVERED = /^GUIA ENTREGADA(?:\s*-\s*(.{1,160}?)\s*-\s*\d{6,20})?$/i;

export function publicTramacoWording(raw: string): string {
  const wording = raw.replace(/\s+/g, ' ').trim();
  return DELIVERED.test(wording) ? 'GUIA ENTREGADA' : wording;
}

// A word for the recipient, which names nobody.
const NO_NAME = /^(?:(?:el |la )?(?:cliente|destinatari[oa]|receptor)|recibid[oa]|entregad[oa])$/i;

/** Who signed, from a delivery scan's wording; never the identity value after the name. */
export function tramacoSigner(raw: string): string | undefined {
  const name = DELIVERED.exec(raw.replace(/\s+/g, ' ').trim())?.[1];
  return name && /\p{L}/u.test(name) && !/\d{6}/.test(name) && !NO_NAME.test(name) ? name : undefined;
}

export function ignoredTramacoWording(raw: string): boolean {
  const wording = raw.replace(/\s+/g, ' ').trim();
  return /^(?:CS - GUIA COLOCADA EN CONTENEDOR CONTRATOS|CI - GUIA RETIRADA DE CONTENEDOR CONTRATOS)(?:\s|$)/i.test(wording)
    || /^(?:DR - INGRESO DE RUTA|INICIO RUTA DE RETIRO)$/i.test(wording);
}

export function tramacoStage(raw: string): ClassifiedWording | null {
  const stage = WORDINGS.get(normalizeStatusWording(publicTramacoWording(raw)));
  return stage ? { stage, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => tramacoStage(wording)?.stage, gaps: [
  ...['CS - GUIA COLOCADA EN CONTENEDOR CONTRATOS CONTRATOS QUITO MATRIZ-QUITO',
    'CS - GUIA COLOCADA EN CONTENEDOR CONTRATOS AGENCIA MANTA AGENCIA MANTA',
    'CI - GUIA RETIRADA DE CONTENEDOR CONTRATOS CONTRATOS QUITO MATRIZ-QUITO',
    'DR - INGRESO DE RUTA', 'INICIO RUTA DE RETIRO'].map(wording => ({
    wording: normalizeStatusWording(wording), note: 'The native parcel timeline omits this document or route-bookkeeping entry.' })),
] };
