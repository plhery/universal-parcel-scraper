import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { TRACKING_BY_NOS_SCRIPTS, withoutScript } from './script.js';

const row = (time: string, description: string, stage?: string, stage_source = 'carrier_map'): CarrierEvent =>
  ({ time, description, ...(stage ? { stage, stage_source } : {}) });
const DELIVERED = row('2026-05-14T13:42:17+08:00', 'Delivered', 'delivered');
const CUSTOMS = row('2026-05-12T11:05:38+08:00', 'Import customs clearance', 'customs');
const ORDERED = row('2026-05-08T16:31:09+08:00', 'Order information received', 'registered');
const answer = (...events: CarrierEvent[]) => ({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
  last_status_text: events[0]!.description, last_update: events[0]!.time, delivered_at: DELIVERED.time, events }) as unknown as CarrierResult;

describe('the script of CTTYEX\'s system', () => {
  it('leaves the order\'s registration, with every later step held back at its clock', () => {
    const result = withoutScript(answer(DELIVERED, CUSTOMS, ORDERED), 'CTTYEX');
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Order information received', last_update: ORDERED.time, events: [ORDERED],
      written_ahead: [DELIVERED.time, CUSTOMS.time],
      planned_events: [{ time: CUSTOMS.time, description: 'Import customs clearance', stage: 'customs' }, { time: DELIVERED.time, description: 'Delivered', stage: 'delivered' }] });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('keeps a row in words the script does not use as a scan, with its stage', () => {
    const real = row('2026-05-13T09:12:44+02:00', 'Package delivered to the recipient', 'delivered', 'wording:language');
    expect(withoutScript(answer(DELIVERED, real, CUSTOMS, ORDERED), 'CTTYEX')).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      current_stage_source: 'wording:language', last_update: real.time, events: [real, ORDERED] });
    const note = row('2026-05-13T09:12:44+02:00', 'Synthetic note');
    expect(withoutScript(answer(note, CUSTOMS, ORDERED), 'CTTYEX')).toMatchObject({ status: 'pending', current_stage: 'registered', events: [note, ORDERED] });
  });

  it('returns an answer without steps as it is, and none for a history of steps alone', () => {
    const registered = answer(ORDERED);
    expect(withoutScript(registered, 'CTTYEX')).toBe(registered);
    expect(() => withoutScript(answer(DELIVERED, CUSTOMS), 'CTTYEX')).toThrow(expect.objectContaining({ kind: 'indeterminate',
      reason: 'written_ahead', message: 'CTTYEX lists only the steps of its script', plannedEvents: [expect.objectContaining({ stage: 'customs' }), expect.objectContaining({ stage: 'delivered' })] }));
  });

  it('names every carrier whose adapter reads the system\'s lookup', () => {
    const carriers = new URL('../', import.meta.url);
    const source = (file: string) => { try { return readFileSync(new URL(file, carriers), 'utf8'); } catch { return ''; } };
    const readers = readdirSync(carriers).filter((id) => ['adapter.ts', 'parser.ts'].some((file) => source(`${id}/${file}`).includes('/tracknumber/getTrackingByNos')));
    expect([...TRACKING_BY_NOS_SCRIPTS].sort()).toEqual(readers.sort());
  });
});
