import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CtcExpressOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.png`, import.meta.url));

describe('CTC Express picture code OCR', () => {
  it('reads pictures the tracker served, and refuses another geometry or format', async () => {
    const worker = new CtcExpressOcr();
    try {
      for (const answer of ['samp', 're97', 'ndjg', '37jq']) {
        expect((await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toLowerCase()).toBe(answer);
      }
      const smaller = await sharp(picture('samp')).resize(110, 35, { fit: 'fill' }).png().toBuffer();
      await expect(worker.solve(smaller, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const jpeg = await sharp(picture('samp')).flatten({ background: '#ffffff' }).jpeg().toBuffer();
      await expect(worker.solve(jpeg, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
