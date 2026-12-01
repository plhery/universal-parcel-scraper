import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseShipLogic } from '../mte-xpress/shiplogic.js';
import { adapter, PORTAL } from './adapter.js';

// MTE Xpress's public sample's reply, moved to Delicate Courier's provider id: every portal on Ship Logic answers alike.
const mte: { shipments: Record<string, unknown>[] } = JSON.parse(readFileSync(new URL('../mte-xpress/fixtures/found.json', import.meta.url), 'utf8'));
const found = { shipments: [{ ...mte.shipments[0], provider_id: 35 }] };
const number = 'UAMTDR3FB';

describe('Delicate Courier', () => {
  it('reads the shipment-level scans of its own provider id', () => {
    const result = parseShipLogic(found, number, PORTAL);
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-10T09:52:18.882Z' });
    expect(result.events).toHaveLength(10);
  });

  it('requires both the whole reference and its own provider id', () => {
    expect(() => parseShipLogic(found, 'ZZZZZZZZZ', PORTAL)).toThrow();
    expect(() => parseShipLogic(mte, number, PORTAL)).toThrow();
  });

  it('asks its own API host with its provider id, and reads only the reference-bound 404 as not found', async () => {
    const asked: string[] = [];
    const track = (body: string) => adapter({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {},
      fetcher: async (url) => { asked.push(String(url)); return new Response(body, { status: 404 }); } }).track({ number: 'zzzzzzzzz' });
    await expect(track('could not find shipment or parcel with reference ZZZZZZZZZ')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track('page not found')).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(asked[0]).toBe('https://api.portal.delicatecourier.co.za/tracking/shipments?tracking_reference=ZZZZZZZZZ&provider_id=35');
  });
});
