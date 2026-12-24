import { describe, expect, it } from 'vitest';
import { signerOrSpot } from './signer.js';

describe('signerOrSpot', () => {
  it('tells a person from a spot and from nobody', () => {
    expect(signerOrSpot('Sample Person')).toEqual({ signed_by: 'Sample Person' });
    for (const spot of ['Front door', 'LEFT AT DOCK 4', 'Reception', 'parcel box']) expect(signerOrSpot(spot)).toEqual({ delivery_note: spot });
    for (const nobody of ['', '-', 'X', '12', 'N/A', 'na', 'Customer', 'no signature']) expect(signerOrSpot(nobody)).toEqual({});
  });
});
