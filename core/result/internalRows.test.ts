import { describe, expect, it } from 'vitest';
import { withoutInternalRows } from './internalRows.js';

describe('withoutInternalRows', () => {
  const surcharge = { description: 'FUEL SURCHARGE', provider_code: 'FSC' };
  const received = { description: 'RECEIVED', provider_code: 'REC', stage: 'accepted' as const };
  const billing = (event: { provider_code?: string | null }) => event.provider_code === 'FSC';

  it('leaves out the rows that tell a reader nothing, in the order of the others', () => {
    expect(withoutInternalRows([surcharge, received, surcharge, received], billing)).toEqual([received, received]);
  });

  it('keeps them when the history holds nothing else', () => {
    expect(withoutInternalRows([surcharge], billing)).toEqual([surcharge]);
    expect(withoutInternalRows([], billing)).toEqual([]);
  });
});
