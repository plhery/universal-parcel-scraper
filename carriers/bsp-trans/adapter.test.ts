import { describe, expect, it } from 'vitest';
import { factsTraceUrl, parseFactsTrace } from '../moran-transportation/facts.js';
import { site } from './adapter.js';

// Synthetic replies in the platform's layout.
const trace = (pro: string, rows: string, delivered = 'No') => `<?xml version="1.0" encoding="ISO8859-1" standalone="yes"?>
<protrace><pronumb>${pro}</pronumb><prodelivered>${delivered}</prodelivered><shiphists>${rows}</shiphists></protrace>`;
const row = (code: string, day: string, time: string, remark = '') =>
  `<shiphist><histcode>${code}</histcode><histdate>${day}</histdate><histtime>${time}</histtime><histremarks>${remark}</histremarks></shiphist>`;
const rows = row('Picked Up', '2026-01-05', '09:10', 'Springfield, IL') + row('Out For Delivery', '2026-01-07', '07:45') + row('Delivered', '2026-01-07', '13:20');

describe('BSP Trans tracking', () => {
  it('asks the carrier\'s own trace on the shared tracker', () => {
    expect(factsTraceUrl(site, '12345678')).toBe('https://tracking.carrierlogistics.com/scripts/bspt.pol/protracexml.htm?pronum=12345678');
  });

  it('reads the rows by the shared wording rules, newest first', () => {
    const result = parseFactsTrace(site, trace('12345678', rows, 'Yes'), '12345678', 200);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-01-07T13:20:00', last_status_text: 'Delivered' });
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'accepted']);
    expect(result.events!.at(-1)).toMatchObject({ location: 'Springfield, IL' });
  });

  it("reads the platform's pickup request as registered, and leaves a wording no rule reads without a stage", () => {
    const booked = row('Pickup Request Received', '2026-01-04', '16:02') + row('Scanned On Dock', '2026-01-04', '17:30');
    const result = parseFactsTrace(site, trace('12345678', booked), '12345678', 200);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(result.events!.map(event => event.stage ?? null)).toEqual([null, 'registered']);
  });

  it('reads the explicit absence reply for the requested number only', () => {
    const absent = '<?xml version="1.0" encoding="ISO8859-1" standalone="yes"?><error><errormessage>Invalid pronumber 12345678</errormessage></error>';
    expect(() => parseFactsTrace(site, absent, '12345678', 200)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFactsTrace(site, absent, '87654321', 200)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects the shorter PRO the tracker answers for a number with leading zeros', () => {
    expect(() => parseFactsTrace(site, trace('12345678', rows), '0012345678', 200)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
});
