import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePdsDirectReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const REFERENCE = '00000000-0000-4000-8000-000000000001';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withOrder = (fields: Record<string, unknown>) => withReply({ order: { ...reply.order, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('PDS Direct', () => {
  it('reads the scans newest first at their wall clocks, once each, and the delivery stage from the status name', () => {
    const result = parsePdsDirectReply(found, ` ${REFERENCE.toLowerCase()} `);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T11:47:05', 'Delivered', 'delivered'],
      ['2026-03-14T08:02:44', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-12T09:41:30', 'Picked up', 'accepted'],
      ['2026-03-11T16:05:12', 'Order received', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-14T11:47:05', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PDS000001|ACC0001|podDate|14-03-2026/);
  });

  it('gives the planned delivery day before delivery, the due date when the page shows it, and none for a collection', () => {
    const planned = parsePdsDirectReply(withReply({ status: 'Planned', milestones: reply.milestones.slice(0, 2) }), REFERENCE);
    expect(planned).toMatchObject({ current_stage: 'accepted', last_status_text: 'Planned', last_update_local: '2026-03-12T09:41:30',
      expected_delivery: '2026-03-14' });
    const due = JSON.parse(withOrder({ showETADateInsteadOfDueDate: false, delivery: { ...reply.order.delivery, dueDate: '2026-03-16' } }));
    expect(parsePdsDirectReply(JSON.stringify({ ...due, status: 'In transit', milestones: reply.milestones.slice(0, 2) }), REFERENCE))
      .toMatchObject({ expected_delivery: '2026-03-16' });
    const collection = JSON.parse(withOrder({ isPickup: true }));
    expect(parsePdsDirectReply(JSON.stringify({ ...collection, status: 'Planned', milestones: reply.milestones.slice(0, 1) }), REFERENCE))
      .toMatchObject({ expected_delivery: null });
    const instant = parsePdsDirectReply(withReply({ status: '', milestones: [{ dateTime: '2026-03-14T11:47:05+00:00', description: 'Delivered' }] }), REFERENCE);
    expect(instant).toMatchObject({ last_update: '2026-03-14T11:47:05.000Z', current_stage: 'delivered', last_status_text: 'Delivered' });
  });

  it('reads null as not found and an order without scans as no history', () => {
    expect(() => parsePdsDirectReply(missing, REFERENCE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePdsDirectReply(withReply({ milestones: [] }), REFERENCE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read, and reads a browser check as a challenge', () => {
    for (const body of ['<html></html>', '[]', '{}', withReply({ order: null }), withReply({ milestones: {} }), withReply({ milestones: ['x'] }),
      withReply({ status: 3 }), withReply({ milestones: [{ dateTime: '14/03/2026 11:47', description: 'Delivered' }] }),
      withReply({ milestones: [{ dateTime: '2026-02-30T11:47:05', description: 'Delivered' }] })]) {
      expect(() => parsePdsDirectReply(body, REFERENCE), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parsePdsDirectReply('<html><title>Just a moment...</title></html>', REFERENCE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('asks for the reference as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: REFERENCE.toLowerCase() })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(REFERENCE)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?reference=${REFERENCE}`);
    expect(init?.method ?? 'GET').toBe('GET');
    // A consumer that drops hyphens stores the link's GUID bare: it is asked for with its hyphens back.
    await expect(tracker.track({ number: REFERENCE.replace(/-/g, '') })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls.at(-1)![0])).toBe(`${LOOKUP}?reference=${REFERENCE}`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(REFERENCE)).resolves.toMatchObject({ known: true });
    for (const number of ['ABC', 'ABCDEFGH', '0000;0001', `${'1'.repeat(65)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: REFERENCE })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: REFERENCE })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: REFERENCE })).rejects.toMatchObject({ kind: 'transport' });
  });
});
