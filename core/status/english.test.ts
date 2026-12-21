// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { statusWordings } from './english.js';

describe('a carrier’s listed wordings', () => {
  const wordings = statusWordings([
    { wording: '已揽收。', english: 'Collected.', stage: 'accepted' },
    { wording: 'Left the hub', stage: 'in_transit' },
    { wording: 'Working on it...', stage: 'in_transit' },
    { wording: 'Notice sent.', stage: null },
  ]);

  it('reads a sentence with its closing full stop or without it', () => {
    for (const wording of ['left the hub', 'left the hub.', 'collected', 'collected.']) expect(wordings.stage(wording), wording).toBeDefined();
    expect(wordings.unstaged('notice sent')).toBe(true);
    expect(wordings.stage('notice sent')).toBeUndefined();
  });

  it('keeps an ellipsis apart from a full stop', () => {
    expect(wordings.stage('working on it...')).toBe('in_transit');
    expect(wordings.stage('working on it')).toBeUndefined();
    expect(wordings.stage('left the hub..')).toBeUndefined();
  });
});
