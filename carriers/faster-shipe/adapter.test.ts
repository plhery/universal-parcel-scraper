import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { parseTracking } from './parser.js';

const fixture = (file: string) => readFileSync(new URL(`./fixtures/${file}.json`, import.meta.url), 'utf8');
describe('Faster Shipe public tracking', () => {
  it('reads the public shipment', () => {
    const result = parseTracking(fixture('found'), 'FS877284074', 200);
    expect(result.current_stage).toBe('delivered');
    expect(result.events?.length).toBe(0);
  });
  it('names the recipient, their town and the driver who delivered the parcel', () => {
    const reply = { ...JSON.parse(fixture('found')), receiverName: 'Ana Exemplu', receiverCity: 'Sample Town', driver: 'Mihai Exemplu' };
    const result = parseTracking(JSON.stringify(reply), 'FS877284074', 200);
    expect(result).toMatchObject({ receiver_name: 'Ana Exemplu', receiver_address: 'Sample Town', courier_name: 'Mihai Exemplu' });
    for (const name of ['Ana Exemplu', 'Mihai Exemplu']) expect(viewerText(result)).not.toContain(name);
    expect(JSON.stringify(result)).not.toContain('get-photo');
    // The driver named before the delivery may be the one who collects the parcel.
    const at = (status: string) => parseTracking(JSON.stringify({ ...reply, status, receiverName: null, receiverCity: 7,
      timeline: reply.timeline.map((step: { status: string }) => ({ ...step, current: step.status === status })) }), 'FS877284074', 200);
    expect(at('received').current_stage).toBe('registered');
    for (const status of ['received', 'picked_up', 'transit']) {
      for (const field of ['receiver_name', 'receiver_address', 'courier_name']) expect(at(status), status).not.toHaveProperty(field);
    }
  });
  it('rejects a different identity', () => {
    expect(() => parseTracking(fixture('found'), 'FS000000000', 200)).toThrow();
  });
  it('recognizes the observed absence reply', () => {
    expect(() => parseTracking(fixture('unknown'), 'FS000000000', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });
  it('keeps an unavailable endpoint distinct from an unknown shipment', () => {
    expect(() => parseTracking('<html>Unavailable</html>', 'FS877284074', 404)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('rejects a changed response', () => {
    expect(() => parseTracking('<html></html>', 'FS877284074', 200)).toThrow();
  });

  it('reads a milestone its map lacks by the shared wording rules', () => {
    // Synthetic: the sample's current milestone reworded.
    const reply = JSON.parse(fixture('found'));
    reply.timeline[3].label = 'Returned to sender';
    expect(parseTracking(JSON.stringify(reply), 'FS877284074', 200)).toMatchObject({ current_stage: 'returned', current_stage_source: 'wording:language' });
  });
});
