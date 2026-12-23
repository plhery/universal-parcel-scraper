import { describe, expect, it } from 'vitest';
import statuses from '../../carriers/topyou/statuses.json' with { type: 'json' };
import { timetabled } from './timetable.js';

describe('timetabled', () => {
  it("tells the steps TopYou writes by the hour from its warehouse's scans and the delivery carrier's", () => {
    for (const description of ['Shipment started the customs clearance process at origin', 'Shipment arrived in the destination country',
      'Shipment completed the customs clearance process at destination', 'Arrived at destination airport', 'Departed from customs',
      'Airline departed from transit or district country.', 'Airline arrived at destination country', 'Import customs clearance and customs release']) {
      expect(timetabled('topyou', description), description).toBe(true);
    }
    for (const description of ['Carrier received the shipment', 'Shipment arrived at a carrier facility', 'Departed from the first mile sorting center',
      'Shipment is out for delivery', 'Shipment delivered to customer', 'Delivered .', 'Arrived at GOFO Regional Destination Facility', '', null]) {
      expect(timetabled('topyou', description), String(description)).toBe(false);
    }
  });

  it('takes no step that ends the journey, and none of a carrier that scans', () => {
    for (const { wording, stage } of statuses.entries as { wording?: string; stage?: string }[]) {
      if (wording && timetabled('topyou', wording)) expect(['in_transit', 'customs'], wording).toContain(stage);
    }
    expect(timetabled('yunexpress', 'Shipment arrived in the destination country')).toBe(false);
  });
});
