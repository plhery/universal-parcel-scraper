import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { parseReply } from './parser.js';

const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
const number = 'SO000014701SO';

describe('King Solutions public tracking reply', () => {
  it('reads the dated scans from the public sample', () => {
    const result = parseReply(found, number);
    expect(result.events).toHaveLength(5);
    expect(result.current_stage).toBe('delivered');
  });

  const noted = (comments: string) => {
    const reply = JSON.parse(found);
    const notes = reply.trackResults[0].externalNotes;
    notes.unshift({ ...notes[0], comments, traceDate: notes[0].traceDate + 60_000 });
    return parseReply(JSON.stringify(reply), number);
  };

  it('keeps who signed for a delivery, not for a pickup', () => {
    const result = noted('Delivered, signed by A Neighbour');
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'A Neighbour' });
    expect(result.events).toHaveLength(6);
    expect(result.events![0]).toMatchObject({ description: 'Delivered, signed by A Neighbour' });
    expect(result).not.toHaveProperty('history_truncated');
    expect(noted('Picked up, signed by A Shipper')).not.toHaveProperty('signed_by');
  });

  it('leaves out only a note holding a code, and marks the history incomplete', () => {
    const result = noted('Gate access code 1234');
    expect(result).toMatchObject({ current_stage: 'delivered', history_truncated: true });
    expect(result.events).toHaveLength(5);
    expect(JSON.stringify(result)).not.toContain('1234');
    expect(parseReply(found, number)).not.toHaveProperty('history_truncated');
  });

  it('gives the consignee and its town, state and ZIP code, and the sender’s name without its place', () => {
    const result = parseReply(found, number);
    expect(result).toMatchObject({ receiver_name: '1916 Boren Life Science Bldg', receiver_address: 'Seattle, WA 98101' });
    expect(JSON.stringify(result)).not.toMatch(/55428|Brooklyn Park/);
    const reply = JSON.parse(found);
    Object.assign(reply.trackResults[0].trackItem, { pickupName: 'Sample Shipper', destName: 'Sample Person', destCity: 'Sampletown' });
    const named = parseReply(JSON.stringify(reply), number);
    expect(named).toMatchObject({ sender_name: 'Sample Shipper', receiver_name: 'Sample Person', receiver_address: 'Sampletown, WA 98101' });
    expect(viewerText(named)).not.toMatch(/Sample Person|Sampletown/);
  });

  it('names the line that hauls the shipment with its own number, and the estimated day while it is on its way', () => {
    expect(parseReply(found, number)).toMatchObject({ expected_delivery: null, delivery_carrier: 'aaa-cooper', delivery_tracking_number: '510463391' });
    const reply = JSON.parse(found);
    Object.assign(reply.trackResults[0].trackItem, { status: 'Enroute', actualDeliveryDate: null, carrier: 'Invented Lines' });
    const riding = parseReply(JSON.stringify(reply), number);
    expect(riding).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2024-04-23' });
    for (const status of ['Cancelled', 'On Hold', 'Available for pickup']) {
      reply.trackResults[0].trackItem.status = status;
      expect(parseReply(JSON.stringify(reply), number).expected_delivery, status).toBeNull();
    }
    expect(riding).not.toHaveProperty('delivery_carrier');
    expect(riding).not.toHaveProperty('delivery_tracking_number');
  });

  it('rejects a reply for another number and an unexpected page', () => {
    expect(() => parseReply(found, 'WRONG')).toThrow();
    expect(() => parseReply('<html>Service unavailable</html>', number)).toThrow();
  });

  it('reads a status its map lacks by the shared wording rules', () => {
    // Synthetic: the sample's status reworded.
    const reply = JSON.parse(found);
    reply.trackResults[0].trackItem.status = 'Returned to sender';
    expect(parseReply(JSON.stringify(reply), number)).toMatchObject({ current_stage: 'returned', current_stage_source: 'wording:language' });
  });
});
