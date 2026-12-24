import { expect, it } from 'vitest';
import type { CarrierResult } from '../core/result/index.js';
import { viewerText } from './viewerText.js';

const result = {
  current_stage: 'delivered', last_status_text: 'Delivered to Ann Example', receiver_name: 'Ann Example', receiver_address: '12 Sample Street\n9999 Exampleton',
  events: [
    { time: '2026-01-02T10:00:00Z', stage: 'delivered', description: 'Delivered to Ann Example', location: '12 Sample Street' },
    { time: '2026-01-02T08:00:00Z', stage: 'out_for_delivery', description: 'With the courier for ANN EXAMPLE' },
    { time: '2026-01-01T08:00:00Z', stage: 'in_transit', description: 'Sorted', location: '9999 Exampleton' },
  ],
} as CarrierResult;

it("keeps the recipient's details from someone the parcel is shared with", () => {
  expect(viewerText(result)).not.toMatch(/ann example|sample street/i);
  expect(viewerText(result)).toContain('9999 Exampleton');
});

it('shows a detail that landed anywhere else', () => {
  expect(viewerText({ ...result, sender_name: 'Ann Example' })).toContain('Ann Example');
  expect(viewerText({ ...result, receiver_name: null })).toContain('ANN EXAMPLE');
});
