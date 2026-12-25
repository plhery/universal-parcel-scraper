import { describe, expect, it } from 'vitest';
import { senderMayBePrivate } from './senders.js';

describe('senderMayBePrivate', () => {
  it('says a post’s, a bus company’s and a parcel shop network’s sender may be a person', () => {
    for (const id of ['4-72', 'canada-post', 'postnord', 'tufesa', 'flecha-amarilla', 'cupost', 'packeta', 'dpd-fr', 'gls-de'])
      expect(senderMayBePrivate(id), id).toBe(true);
  });

  it('says a shop deliverer’s and a freight carrier’s is a firm', () => {
    for (const id of ['budbee', 'paack', 'trunkrs', 'saia', 'rl-carriers', 'heppner', 'la-poste', 'evri-uk', 'oak-harbor', 'topdelivery'])
      expect(senderMayBePrivate(id), id).toBe(false);
  });

  it('takes a carrier nobody has judged for one where people send', () => {
    for (const id of ['no-such-carrier', '', 'constructor']) expect(senderMayBePrivate(id), id).toBe(true);
  });
});
