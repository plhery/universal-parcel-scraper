import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { RrsLogisticsOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.jpg`, import.meta.url));

describe('RRS Logistics picture code OCR', () => {
  it('reads pictures the order search served, and refuses another geometry or format', async () => {
    const worker = new RrsLogisticsOcr();
    try {
      for (const answer of ['9853', '3623', '2191']) {
        expect(await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toBe(answer);
      }
      const smaller = await sharp(picture('9853')).resize(80, 32, { fit: 'fill' }).jpeg().toBuffer();
      await expect(worker.solve(smaller, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const png = await sharp(picture('9853')).png().toBuffer();
      await expect(worker.solve(png, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
