import { smartKargoAdapter } from '../akasa-air-cargo/adapter.js';
import type { SmartKargoPortal } from '../akasa-air-cargo/smartKargo.js';
import { stageForWording } from '../akasa-air-cargo/status.js';

/** Cebu Pacific's SmartKargo tracker, opened from its link with the prefix 203; the milestones are the platform's, its dates month first. */
export const CEBU: SmartKargoPortal = {
  provider: 'cebu-pacific-cargo', tracker: 'https://cebu.smartkargo.com/FrmAWBTracking.aspx', prefix: '203', route: 'link', monthFirst: true, stageForWording,
};

// No recognition: every airline's waybills share the format, so no detection rule offers Cebu Pacific Cargo.
export const adapter = smartKargoAdapter(CEBU);
