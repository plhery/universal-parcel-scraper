import { describe, expect, it } from 'vitest';
import { signerOrSpot } from './signer.js';

describe('signerOrSpot', () => {
  it('tells a person from a spot and from nobody', () => {
    expect(signerOrSpot('Sample Person')).toEqual({ signed_by: 'Sample Person' });
    for (const spot of ['Front door', 'LEFT AT DOCK 4', 'Reception', 'parcel box', 'RECEPCION', 'Vigilancia', 'portaria']) expect(signerOrSpot(spot)).toEqual({ delivery_note: spot });
    for (const nobody of ['', '-', 'X', '12', 'N/A', 'na', 'no signature', 'STAMP & SIGN', 'signature', 'Stamped', 'POR ASIGNAR', 'CC 12345678']) expect(signerOrSpot(nobody)).toEqual({});
    for (const recipient of ['Customer', 'EL MISMO', 'Titular', 'self']) expect(signerOrSpot(recipient)).toEqual({ signed_by: 'Recipient' });
    for (const numbered of ['Sample Person CC 12345678', 'Sample Person - 12.345.678', 'Sample Person (12345678)']) {
      expect(signerOrSpot(numbered)).toEqual({ signed_by: 'Sample Person' });
    }
  });
});
