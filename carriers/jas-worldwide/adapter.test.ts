import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseDetails, parseReference } from './parser.js';

const grid = readFileSync(new URL('./fixtures/grid.txt', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/grid-unknown.txt', import.meta.url), 'utf8');
const detail = readFileSync(new URL('./fixtures/detail.txt', import.meta.url), 'utf8');
type Row = Record<string, unknown>;
const houseBill = 'ANR10415172';
const shipmentRef = 'S610415172';
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/x-component' } });

describe('MyJAS public freight tracking', () => {
  it('resolves a house bill and reads completed milestones through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(grid)).mockResolvedValueOnce(reply(detail));
    const result = await adapter({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher, userAgent: 'adapter-test' }).track({ number: houseBill });
    expect(fetcher).toHaveBeenNthCalledWith(2, expect.stringContaining(`shipmentNumber=${houseBill}`),
      expect.objectContaining({ method: 'POST', body: JSON.stringify([shipmentRef]), signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ 'User-Agent': 'adapter-test' }) }));
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-11-19T08:51:00', weight_kg: 19635.25 });
    expect(result).not.toHaveProperty('expected_delivery');
    expect(result.events).toContainEqual(expect.objectContaining({ description: 'Delivered', stage: 'delivered' }));
    expect(result.events).not.toContainEqual(expect.objectContaining({ provider_code: 'CCR' }));
  });

  it('expects the shipment on the day of its own planned delivery, and adds up only kilograms', () => {
    const [head, row] = detail.trim().split('\n') as [string, string];
    const parse = (change: (reply: Row, delivery: Row) => void) => {
      const body = JSON.parse(row.slice(2)) as Row & { milestonesNew: Row[] };
      const delivery = body.milestonesNew.find((entry) => entry.eventCode === 'DCF')!;
      Object.assign(delivery, { isCompleted: false, actualDate: null });
      change(body, delivery);
      return parseDetails(`${head}\n1:${JSON.stringify(body)}`, { houseBill, shipmentRef });
    };
    expect(parse((_, delivery) => { delivery.estimatedDate = '2026-11-20T10:00:00'; })).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-11-20' });
    // The newest scan is of 19 November.
    expect(parse((_, delivery) => { delivery.estimatedDate = '2026-11-18T10:00:00'; })).not.toHaveProperty('expected_delivery');
    const bare = parse((body) => { body.packingLines = [{ weight: 9538, weightUnit: 'KG' }, { weight: 200, weightUnit: 'LB' }]; });
    for (const field of ['expected_delivery', 'weight_kg']) expect(bare).not.toHaveProperty(field);
  });

  it('distinguishes an empty public grid from an invalid or unrelated reply', () => {
    expect(() => parseReference(missing, 'ANR99999999')).toThrow(NotFoundError);
    expect(() => parseReference('<html>Invalid</html>', houseBill)).toThrow(/search results/i);
    expect(() => parseReference(grid, houseBill.slice(0, -1))).toThrow(/whole shipment/i);
    expect(() => parseDetails(detail, { houseBill, shipmentRef: 'S999999999' })).toThrow(/another shipment/i);
  });
});
