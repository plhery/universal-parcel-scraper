import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ChallengeError, NotFoundError } from '../../core/errors/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { parseTracking } from './parser.js';

const found = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/missing.json', import.meta.url), 'utf8');

// The cards the page puts beside the journey, and the name in its delivery's row, all invented.
const cards = (consignee: string, destination: string, [day, month, year]: readonly string[]) => `<div class="estimated-delivery-card">
  <div class="delivery-day">${day}</div><div class="delivery-month">${month}</div><div class="delivery-year">${year}</div></div>
  <div class="shipment-details"><div class="info-card"><div class="info-card-label">Consignee</div><div class="info-card-value">${consignee}</div>
  <div class="info-card-address"></div><br><div class="info-card-label">Destination</div><div class="info-card-value">${destination}</div></div></div>`;
const taken = found.replace(/<span class="tracking-location">Location\s+at RUDRAPUR<\/span>/,
  '$&</div><div class="timeline-location"><span class="tracking-location">Recipient Name:- Example Trading</span>');
/** The journey before its delivery. */
const moving = found.replace(/Shipment Deliver at/, 'Shipment Reached at');

describe('Relay Express docket tracking', () => {
  it('names the consignee, the town and who took a delivered docket, whose estimate is over', () => {
    const result = parseTracking(cards('EXAMPLE INDIA', 'RUDRAPUR', ['28', 'August', '2025']) + taken, '24VJWD3700135');
    expect(result).toMatchObject({ receiver_name: 'EXAMPLE INDIA', receiver_address: 'RUDRAPUR', signed_by: 'Example Trading' });
    expect(result).not.toHaveProperty('expected_delivery');
    const shared = viewerText(result);
    expect(shared).not.toContain('EXAMPLE INDIA');
    expect(shared).not.toContain('Example Trading');
  });

  it('keeps the estimated day until a scan passes it, and reads nothing from blank cards', () => {
    const due = (day: readonly string[]) => parseTracking(cards('-', '', day) + moving, '24VJWD3700135');
    expect(due(['30', 'August', '2025'])).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2025-08-30' });
    for (const day of [['19', 'August', '2025'], ['', '', ''], ['31', 'June', '2026']]) expect(due(day)).not.toHaveProperty('expected_delivery');
    const result = due(['30', 'August', '2025']);
    for (const field of ['receiver_name', 'receiver_address', 'signed_by']) expect(result).not.toHaveProperty(field);
    expect(parseTracking(taken.replace('Example Trading', 'Self'), '24VJWD3700135')).not.toHaveProperty('signed_by');
    expect(parseTracking(taken.replace('Shipment Deliver at', 'Shipment Reached at'), '24VJWD3700135')).not.toHaveProperty('signed_by');
  });

  it('reads delivery and its scan clock without opening proof attachments', () => {
    const result = parseTracking(found, '24VJWD3700135');
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2025-08-28T17:57:00' });
    expect(result.events).toHaveLength(14);
    expect(result.events?.[0]?.location).toBe('RUDRAPUR');
  });

  it('preserves the distinction between a missing docket, a challenge and another docket', () => {
    expect(() => parseTracking(missing, '24VJWD9999999')).toThrow(NotFoundError);
    expect(() => parseTracking('{"success":false,"message":"Captcha is required"}', '24VJWD3700135')).toThrow(ChallengeError);
    expect(() => parseTracking(found, '24VJWD9999999')).toThrow(/another docket/i);
  });
});
